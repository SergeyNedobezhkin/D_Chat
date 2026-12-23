import { Roles } from "../../common/decorators/roles.decorator";
import type {
  AddContactResponse,
  ListContactsResponse,
  RemoveContactResponse,
} from "@d-chat/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  ParseUUIDPipe,
  Post,
  Query,
} from "@nestjs/common";

import type { AuthPrincipal } from "../../common/auth-principal";
import { AtomicAudit } from "../../common/decorators/atomic-audit.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ContactsService } from "./contacts.service";
import { AddContactDto, ListContactsQueryDto } from "./dto/contacts.dto";

@Roles("OWNER", "ADMIN", "EMPLOYEE", "SUPPORT", "SECURITY_ADMIN")
@Controller("contacts")
export class ContactsController {
  constructor(private readonly contacts: ContactsService) {}

  @Get()
  list(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: ListContactsQueryDto,
  ): Promise<ListContactsResponse> {
    return this.contacts.list(principal, query);
  }

  @Post()
  @AtomicAudit()
  add(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: AddContactDto,
  ): Promise<AddContactResponse> {
    return this.contacts.add(principal, body.userId);
  }

  @Delete()
  @AtomicAudit()
  remove(
    @CurrentUser() principal: AuthPrincipal,
    @Query("userId", ParseUUIDPipe) userId: string,
  ): Promise<RemoveContactResponse> {
    return this.contacts.remove(principal, userId);
  }
}
