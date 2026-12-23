import { Roles } from "../../common/decorators/roles.decorator";
import type { SearchUsersResponse } from "@d-chat/contracts";
import { Controller, Get, Query } from "@nestjs/common";

import type { AuthPrincipal } from "../../common/auth-principal";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ContactsService } from "./contacts.service";
import { SearchUsersQueryDto } from "./dto/contacts.dto";

@Roles("OWNER", "ADMIN", "EMPLOYEE", "SUPPORT", "SECURITY_ADMIN")
@Controller("users")
export class DirectoryController {
  constructor(private readonly contacts: ContactsService) {}

  @Get("search")
  search(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: SearchUsersQueryDto,
  ): Promise<SearchUsersResponse> {
    return this.contacts.search(principal, query);
  }
}
