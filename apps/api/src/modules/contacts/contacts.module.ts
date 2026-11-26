import { Module } from "@nestjs/common";

import { ContactsController } from "./contacts.controller";
import { ContactsService } from "./contacts.service";
import { DirectoryController } from "./directory.controller";

@Module({
  controllers: [ContactsController, DirectoryController],
  providers: [ContactsService],
})
export class ContactsModule {}
