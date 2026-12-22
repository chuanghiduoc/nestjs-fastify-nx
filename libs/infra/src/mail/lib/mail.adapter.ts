import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

export interface MailEnv {
  readonly MAIL_HOST: string;
  readonly MAIL_PORT: number;
  readonly MAIL_USER?: string;
  readonly MAIL_PASSWORD?: string;
  readonly MAIL_IGNORE_TLS: boolean;
  readonly MAIL_SECURE: boolean;
  readonly MAIL_REQUIRE_TLS: boolean;
  readonly MAIL_DEFAULT_NAME: string;
  readonly MAIL_DEFAULT_EMAIL: string;
}

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  messageId?: string;
}

const SMTP_CONNECTION_TIMEOUT_MS = 10_000;
const SMTP_IDLE_TIMEOUT_MS = 30_000;

@Injectable()
export class MailAdapter implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MailAdapter.name);
  private transport!: Transporter;
  private from!: string;
  private stopped = false;

  constructor(private readonly config: ConfigService<MailEnv, true>) {}

  onModuleInit(): void {
    const user = this.config.get('MAIL_USER', { infer: true });

    this.transport = nodemailer.createTransport({
      host: this.config.get('MAIL_HOST', { infer: true }),
      port: this.config.get('MAIL_PORT', { infer: true }),
      auth: user
        ? {
            user,
            pass: this.config.get('MAIL_PASSWORD', { infer: true }),
          }
        : undefined,
      ignoreTLS: this.config.get('MAIL_IGNORE_TLS', { infer: true }),
      secure: this.config.get('MAIL_SECURE', { infer: true }),
      requireTLS: this.config.get('MAIL_REQUIRE_TLS', { infer: true }),
      connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
      socketTimeout: SMTP_IDLE_TIMEOUT_MS,
    });

    const name = this.config.get('MAIL_DEFAULT_NAME', { infer: true });
    const email = this.config.get('MAIL_DEFAULT_EMAIL', { infer: true });
    this.from = `"${name}" <${email}>`;

    void this.verifyWithRetry();
  }

  onModuleDestroy(): void {
    this.stopped = true;
  }

  private async verifyWithRetry(): Promise<void> {
    const attempts = 3;
    for (let attempt = 1; attempt <= attempts && !this.stopped; attempt++) {
      try {
        await this.transport.verify();
        this.logger.log('Mail transport verified');
        return;
      } catch (err) {
        if (this.stopped) return;
        if (attempt === attempts) {
          this.logger.error(
            { err },
            'SMTP transport verification failed; deliveries will retry through the queue and DLQ',
          );
          return;
        }
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 1_000);
          timer.unref();
        });
      }
    }
  }

  async send(opts: SendMailOptions): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...opts });
  }
}
