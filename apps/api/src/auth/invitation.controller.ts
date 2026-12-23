import type {
  AcceptInvitationResponse,
  IssueInvitationResponse,
  ListInvitationsResponse,
  RevokeInvitationResponse,
} from "@d-chat/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";

import type { AuthPrincipal } from "../common/auth-principal";
import { AtomicAudit } from "../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { OptionalAuth } from "../common/decorators/optional-auth.decorator";
import { Roles } from "../common/decorators/roles.decorator";
import { AcceptInvitationDto } from "./dto/accept-invitation.dto";
import { IssueInvitationDto } from "./dto/issue-invitation.dto";
import { ListInvitationsQueryDto } from "./dto/list-invitations.dto";
import { InvitationService } from "./invitation.service";

@Controller("invitations")
export class InvitationController {
  constructor(private readonly invitations: InvitationService) {}

  @Get()
  @Roles("OWNER", "ADMIN")
  list(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: ListInvitationsQueryDto,
  ): Promise<ListInvitationsResponse> {
    return this.invitations.list(principal, query);
  }

  // The target determines whether workspace or client management is required.
  @Post()
  @AtomicAudit()
  @HttpCode(HttpStatus.CREATED)
  issue(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: IssueInvitationDto,
  ): Promise<IssueInvitationResponse> {
    return this.invitations.issue(principal, body);
  }

  @Delete(":invitationId")
  @Roles("OWNER", "ADMIN")
  @AtomicAudit()
  revoke(
    @CurrentUser() principal: AuthPrincipal,
    @Param("invitationId", ParseUUIDPipe) invitationId: string,
  ): Promise<RevokeInvitationResponse> {
    return this.invitations.revoke(principal, invitationId);
  }

  @OptionalAuth()
  @Post("accept")
  @AtomicAudit()
  async accept(
    @Body() body: AcceptInvitationDto,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @CurrentUser() principal?: AuthPrincipal,
  ): Promise<AcceptInvitationResponse> {
    const result = await this.invitations.accept(body, request.ip, principal);
    reply.status(
      result.provisioned && !result.deduplicated
        ? HttpStatus.CREATED
        : HttpStatus.OK,
    );
    return result;
  }
}
