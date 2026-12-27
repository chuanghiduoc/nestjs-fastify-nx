import {
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Put,
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { ApiCookieAuth, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonErrors } from '@nestjs-fastify-nx/contracts';
import { CurrentUser, Roles, type AuthenticatedSession } from '@nestjs-fastify-nx/infra/auth';
import { PLATFORM_ROLES } from '@nestjs-fastify-nx/shared';
import { BanUserCommand } from '../../application/commands/ban-user';
import { UnbanUserCommand } from '../../application/commands/unban-user';

@ApiTags('users')
@Controller('users/:id/ban')
@ApiCookieAuth('session')
export class UserBansController {
  constructor(private readonly commandBus: CommandBus) {}

  @Put()
  @Roles(PLATFORM_ROLES.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Ban a user',
    description:
      'Platform staff only. Ends every session of the user and refuses new sign-ins. A second call changes nothing. You cannot ban yourself.',
  })
  @ApiNoContentResponse({ description: 'The user is banned.' })
  @ApiCommonErrors({ validation: true, notFound: true })
  async ban(
    @CurrentUser() user: AuthenticatedSession,
    @Param('id', new ParseUUIDPipe({ version: '7' })) id: string,
  ): Promise<void> {
    await this.commandBus.execute(new BanUserCommand(user.userId, id));
  }

  @Delete()
  @Roles(PLATFORM_ROLES.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove the ban of a user',
    description:
      'Platform staff only. The user can sign in again. A user without a ban stays as they are.',
  })
  @ApiNoContentResponse({ description: 'The user has no ban.' })
  @ApiCommonErrors({ validation: true, notFound: true })
  async unban(
    @CurrentUser() user: AuthenticatedSession,
    @Param('id', new ParseUUIDPipe({ version: '7' })) id: string,
  ): Promise<void> {
    await this.commandBus.execute(new UnbanUserCommand(user.userId, id));
  }
}
