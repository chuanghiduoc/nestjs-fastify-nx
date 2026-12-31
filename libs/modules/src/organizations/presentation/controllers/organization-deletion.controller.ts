import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ApiAcceptedResponse,
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiCommonErrors } from '@nestjs-fastify-nx/contracts';
import {
  CurrentUser,
  RequestLocale,
  requireOrganizationId,
  requireVerifiedEmail,
  type AuthenticatedSession,
} from '@nestjs-fastify-nx/infra/auth';
import { RequirePermission } from '@nestjs-fastify-nx/infra/authorization';
import { PERMISSIONS } from '@nestjs-fastify-nx/shared';
import { CancelOrganizationDeletionCommand } from '../../application/commands/cancel-organization-deletion';
import { ConfirmOrganizationDeletionCommand } from '../../application/commands/confirm-organization-deletion';
import { RequestOrganizationDeletionCommand } from '../../application/commands/request-organization-deletion';
import { GetOrganizationDeletionQuery } from '../../application/queries/get-organization-deletion';
import {
  ConfirmOrganizationDeletionDto,
  OrganizationDeletionResponseDto,
} from '../dto/organization-deletion.dto';

const REQUEST_LIMIT = { default: { limit: 5, ttl: 3_600_000 } };

@ApiTags('organizations')
@Controller('organizations/current/deletion')
@ApiCookieAuth('session')
export class OrganizationDeletionController {
  constructor(
    private readonly queryBus: QueryBus,
    private readonly commandBus: CommandBus,
  ) {}

  @Get()
  @RequirePermission(PERMISSIONS.ORGANIZATION_READ)
  @ApiOperation({
    summary: 'Read the scheduled deletion of the active organization',
    description: 'A request that nobody confirmed yet is not a scheduled deletion.',
  })
  @ApiOkResponse({ type: OrganizationDeletionResponseDto, description: 'Scheduled deletion.' })
  @ApiCommonErrors({ validation: false })
  read(@CurrentUser() user: AuthenticatedSession): Promise<OrganizationDeletionResponseDto> {
    return this.queryBus.execute(new GetOrganizationDeletionQuery(requireOrganizationId(user)));
  }

  @Post()
  @RequirePermission(PERMISSIONS.ORGANIZATION_DELETE)
  @Throttle(REQUEST_LIMIT)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Ask to delete the active organization',
    description:
      'Mails a confirmation link to the caller, whose email address must be verified. The link is valid for 24 hours and replaces an earlier one. Nothing is scheduled before the confirmation.',
  })
  @ApiAcceptedResponse({ description: 'The confirmation email is queued.' })
  @ApiCommonErrors({ notFound: true, conflict: true, validation: false })
  request(
    @CurrentUser() user: AuthenticatedSession,
    @RequestLocale() locale: string,
  ): Promise<void> {
    requireVerifiedEmail(user);
    return this.commandBus.execute(
      new RequestOrganizationDeletionCommand(
        requireOrganizationId(user),
        { userId: user.userId, name: user.name, email: user.email },
        locale,
      ),
    );
  }

  @Post('confirm')
  @RequirePermission(PERMISSIONS.ORGANIZATION_DELETE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm the deletion of the active organization',
    description:
      'Schedules the deletion after the grace period. Only the member who asked can confirm, with the same active organization. The token works one time.',
  })
  @ApiOkResponse({ type: OrganizationDeletionResponseDto, description: 'Deletion scheduled.' })
  @ApiCommonErrors({ validation: true })
  confirm(
    @CurrentUser() user: AuthenticatedSession,
    @Body() dto: ConfirmOrganizationDeletionDto,
  ): Promise<OrganizationDeletionResponseDto> {
    return this.commandBus.execute(
      new ConfirmOrganizationDeletionCommand(requireOrganizationId(user), user.userId, dto.token),
    );
  }

  @Delete()
  @RequirePermission(PERMISSIONS.ORGANIZATION_DELETE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Cancel the deletion of the active organization',
    description:
      'Removes a scheduled deletion and a request that is not confirmed. Without one, it does nothing.',
  })
  @ApiNoContentResponse({ description: 'No deletion is scheduled.' })
  @ApiCommonErrors({ validation: false })
  cancel(@CurrentUser() user: AuthenticatedSession): Promise<void> {
    return this.commandBus.execute(
      new CancelOrganizationDeletionCommand(requireOrganizationId(user), user.userId),
    );
  }
}
