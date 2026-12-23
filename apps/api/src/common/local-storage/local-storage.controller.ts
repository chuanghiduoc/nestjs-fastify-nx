import '@fastify/multipart';
import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '@nestjs-fastify-nx/infra/auth';
import {
  LOCAL_STORAGE_CONTROLLER_PATH,
  LOCAL_STORAGE_DOWNLOAD_ROUTE,
  LOCAL_STORAGE_UPLOAD_ROUTE,
  requireLocalStorage,
  type LocalStorageAdapter,
} from '@nestjs-fastify-nx/infra/storage';
import { STORAGE_PORT, type StoragePort } from '@nestjs-fastify-nx/core';
import type { EnvConfig } from '../../config/env.validation';
import { LocalDownloadQueryDto } from './local-download-query.dto';

const FILE_FIELD = 'file';
const MAX_FORM_FIELDS = 16;
const MAX_FORM_FIELD_BYTES = 8 * 1024;
const UPLOAD_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@ApiExcludeController()
@Public()
@Controller(LOCAL_STORAGE_CONTROLLER_PATH)
export class LocalStorageController {
  private readonly storage: LocalStorageAdapter;
  private readonly partLimits: Record<
    'fieldSize' | 'fileSize' | 'files' | 'fields' | 'parts',
    number
  >;

  constructor(@Inject(STORAGE_PORT) storage: StoragePort, config: ConfigService<EnvConfig, true>) {
    this.storage = requireLocalStorage(storage);
    this.partLimits = {
      fieldSize: MAX_FORM_FIELD_BYTES,
      fileSize: config.get('UPLOAD_MAX_FILE_BYTES', { infer: true }) + 1,
      files: Number.MAX_SAFE_INTEGER,
      fields: Number.MAX_SAFE_INTEGER,
      parts: Number.MAX_SAFE_INTEGER,
    };
  }

  @Post(LOCAL_STORAGE_UPLOAD_ROUTE)
  @Throttle(UPLOAD_LIMIT)
  @HttpCode(HttpStatus.NO_CONTENT)
  async upload(@Req() request: FastifyRequest): Promise<void> {
    try {
      await this.receive(request);
    } finally {
      request.raw.unpipe();
      request.raw.resume();
    }
  }

  private async receive(request: FastifyRequest): Promise<void> {
    if (!request.isMultipart()) throw new BadRequestException('Expected multipart/form-data.');
    const fields: Record<string, string> = {};
    let fieldCount = 0;
    for await (const part of request.parts({ limits: this.partLimits })) {
      if (part.type === 'field') {
        fieldCount += 1;
        if (fieldCount > MAX_FORM_FIELDS || typeof part.value !== 'string') {
          throw new BadRequestException('Unexpected form field.');
        }
        fields[part.fieldname] = part.value;
        continue;
      }
      if (part.fieldname !== FILE_FIELD) {
        throw new BadRequestException('Only a file field named file is accepted.');
      }
      await this.storage.acceptPresignedUpload(fields, part.file);
      return;
    }
    throw new BadRequestException('A file field named file is required.');
  }

  @Get(LOCAL_STORAGE_DOWNLOAD_ROUTE)
  async download(@Query() query: LocalDownloadQueryDto, @Res() reply: FastifyReply): Promise<void> {
    const download = await this.storage.openSignedDownload(query);
    if (!download) throw new NotFoundException();
    void reply
      .header('content-type', download.contentType)
      .header('content-length', String(download.size))
      .header('content-disposition', 'attachment')
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, no-store')
      .send(download.stream);
  }
}
