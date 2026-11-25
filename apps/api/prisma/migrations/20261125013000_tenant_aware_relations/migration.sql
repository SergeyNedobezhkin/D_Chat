-- Tenant-scoped relation targets
CREATE UNIQUE INDEX "User_tenantId_id_key" ON "User"("tenantId", "id");
CREATE UNIQUE INDEX "Chat_tenantId_id_key" ON "Chat"("tenantId", "id");
CREATE UNIQUE INDEX "Message_tenantId_id_key" ON "Message"("tenantId", "id");
CREATE UNIQUE INDEX "RefreshToken_tenantId_id_key" ON "RefreshToken"("tenantId", "id");

-- Replace keys that did not include tenantId
ALTER TABLE "ChatMember" DROP CONSTRAINT "ChatMember_pkey";
ALTER TABLE "ChatMember" ADD CONSTRAINT "ChatMember_pkey"
  PRIMARY KEY ("tenantId", "chatId", "userId");

ALTER TABLE "MessageRead" DROP CONSTRAINT "MessageRead_pkey";
ALTER TABLE "MessageRead" ADD CONSTRAINT "MessageRead_pkey"
  PRIMARY KEY ("tenantId", "messageId", "userId");

DROP INDEX "Message_chatId_clientMessageId_key";
CREATE UNIQUE INDEX "Message_tenantId_chatId_clientMessageId_key"
  ON "Message"("tenantId", "chatId", "clientMessageId");

DROP INDEX "RefreshToken_replacedById_key";
CREATE UNIQUE INDEX "RefreshToken_tenantId_replacedById_key"
  ON "RefreshToken"("tenantId", "replacedById");

-- Replace direct relations with tenant-aware foreign keys
ALTER TABLE "Chat" DROP CONSTRAINT "Chat_createdById_fkey";
ALTER TABLE "Chat" ADD CONSTRAINT "Chat_createdById_fkey"
  FOREIGN KEY ("tenantId", "createdById") REFERENCES "User"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ChatMember" DROP CONSTRAINT "ChatMember_chatId_fkey";
ALTER TABLE "ChatMember" DROP CONSTRAINT "ChatMember_userId_fkey";
ALTER TABLE "ChatMember" ADD CONSTRAINT "ChatMember_chatId_fkey"
  FOREIGN KEY ("tenantId", "chatId") REFERENCES "Chat"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatMember" ADD CONSTRAINT "ChatMember_userId_fkey"
  FOREIGN KEY ("tenantId", "userId") REFERENCES "User"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Message" DROP CONSTRAINT "Message_chatId_fkey";
ALTER TABLE "Message" DROP CONSTRAINT "Message_senderId_fkey";
ALTER TABLE "Message" DROP CONSTRAINT "Message_replyToMessageId_fkey";
ALTER TABLE "Message" ADD CONSTRAINT "Message_chatId_fkey"
  FOREIGN KEY ("tenantId", "chatId") REFERENCES "Chat"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Message" ADD CONSTRAINT "Message_senderId_fkey"
  FOREIGN KEY ("tenantId", "senderId") REFERENCES "User"("tenantId", "id")
  ON DELETE SET NULL ("senderId") ON UPDATE CASCADE;
ALTER TABLE "Message" ADD CONSTRAINT "Message_replyToMessageId_fkey"
  FOREIGN KEY ("tenantId", "replyToMessageId") REFERENCES "Message"("tenantId", "id")
  ON DELETE SET NULL ("replyToMessageId") ON UPDATE CASCADE;

ALTER TABLE "MessageRead" DROP CONSTRAINT "MessageRead_chatId_fkey";
ALTER TABLE "MessageRead" DROP CONSTRAINT "MessageRead_messageId_fkey";
ALTER TABLE "MessageRead" DROP CONSTRAINT "MessageRead_userId_fkey";
ALTER TABLE "MessageRead" ADD CONSTRAINT "MessageRead_chatId_fkey"
  FOREIGN KEY ("tenantId", "chatId") REFERENCES "Chat"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MessageRead" ADD CONSTRAINT "MessageRead_messageId_fkey"
  FOREIGN KEY ("tenantId", "messageId") REFERENCES "Message"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MessageRead" ADD CONSTRAINT "MessageRead_userId_fkey"
  FOREIGN KEY ("tenantId", "userId") REFERENCES "User"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RefreshToken" DROP CONSTRAINT "RefreshToken_userId_fkey";
ALTER TABLE "RefreshToken" DROP CONSTRAINT "RefreshToken_replacedById_fkey";
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey"
  FOREIGN KEY ("tenantId", "userId") REFERENCES "User"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_replacedById_fkey"
  FOREIGN KEY ("tenantId", "replacedById") REFERENCES "RefreshToken"("tenantId", "id")
  ON DELETE SET NULL ("replacedById") ON UPDATE CASCADE;

ALTER TABLE "AuditLog" DROP CONSTRAINT "AuditLog_actorId_fkey";
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorId_fkey"
  FOREIGN KEY ("tenantId", "actorId") REFERENCES "User"("tenantId", "id")
  ON DELETE SET NULL ("actorId") ON UPDATE CASCADE;
