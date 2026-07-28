CREATE TABLE `feature_flags` (
	`tenant_id` text NOT NULL,
	`key` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`updated_by` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`tenant_id`, `key`),
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "feature_flags_enabled_check" CHECK("feature_flags"."enabled" in (0, 1))
);
--> statement-breakpoint
CREATE INDEX `feature_flags_tenant_updated_idx` ON `feature_flags` (`tenant_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`conversation_id` text,
	`email` text NOT NULL,
	`display_name` text,
	`tenant_role` text DEFAULT 'member' NOT NULL,
	`member_role` text DEFAULT 'member' NOT NULL,
	`account_type` text DEFAULT 'internal' NOT NULL,
	`token_hash` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`invited_by` text NOT NULL,
	`accepted_by` text,
	`expires_at` text NOT NULL,
	`accepted_at` text,
	`revoked_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invited_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`accepted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "invitations_tenant_role_check" CHECK("invitations"."tenant_role" in ('admin', 'manager', 'member', 'auditor', 'guest')),
	CONSTRAINT "invitations_member_role_check" CHECK("invitations"."member_role" in ('admin', 'member', 'guest')),
	CONSTRAINT "invitations_account_type_check" CHECK("invitations"."account_type" in ('internal', 'customer')),
	CONSTRAINT "invitations_status_check" CHECK("invitations"."status" in ('pending', 'accepted', 'revoked', 'expired'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invitations_token_hash_uidx` ON `invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `invitations_tenant_status_created_idx` ON `invitations` (`tenant_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `invitations_tenant_email_idx` ON `invitations` (`tenant_id`,`email`);--> statement-breakpoint
CREATE INDEX `invitations_conversation_idx` ON `invitations` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `media_objects` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`uploader_id` text NOT NULL,
	`object_key` text NOT NULL,
	`file_name` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`purpose` text DEFAULT 'attachment' NOT NULL,
	`duration_ms` integer,
	`status` text DEFAULT 'available' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`uploader_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "media_objects_size_check" CHECK("media_objects"."size" > 0),
	CONSTRAINT "media_objects_purpose_check" CHECK("media_objects"."purpose" in ('voice', 'video-message', 'attachment')),
	CONSTRAINT "media_objects_status_check" CHECK("media_objects"."status" in ('available', 'deleted'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_objects_object_key_uidx` ON `media_objects` (`object_key`);--> statement-breakpoint
CREATE INDEX `media_objects_tenant_conversation_idx` ON `media_objects` (`tenant_id`,`conversation_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `media_objects_uploader_idx` ON `media_objects` (`tenant_id`,`uploader_id`);--> statement-breakpoint
CREATE TABLE `__dchat_receipts_0004` (
	`tenant_id` text NOT NULL,
	`message_id` text NOT NULL,
	`user_id` text NOT NULL,
	`delivered_at` text,
	`read_at` text
);
--> statement-breakpoint
INSERT INTO `__dchat_receipts_0004` (`tenant_id`, `message_id`, `user_id`, `delivered_at`, `read_at`)
SELECT `tenant_id`, `message_id`, `user_id`, `delivered_at`, `read_at` FROM `receipts`;--> statement-breakpoint
CREATE TABLE `__dchat_message_reactions_0004` (
	`tenant_id` text NOT NULL,
	`message_id` text NOT NULL,
	`user_id` text NOT NULL,
	`emoji` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__dchat_message_reactions_0004` (`tenant_id`, `message_id`, `user_id`, `emoji`, `created_at`)
SELECT `tenant_id`, `message_id`, `user_id`, `emoji`, `created_at` FROM `message_reactions`;--> statement-breakpoint
DROP TABLE `receipts`;--> statement-breakpoint
DROP TABLE `message_reactions`;--> statement-breakpoint
PRAGMA defer_foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`sender_id` text NOT NULL,
	`kind` text DEFAULT 'text' NOT NULL,
	`body` text NOT NULL,
	`reply_to_id` text,
	`forwarded_from_id` text,
	`media_id` text,
	`client_nonce` text,
	`status` text DEFAULT 'visible' NOT NULL,
	`edited_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sender_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`reply_to_id`) REFERENCES `__new_messages`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`forwarded_from_id`) REFERENCES `__new_messages`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`media_id`) REFERENCES `media_objects`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "messages_kind_check" CHECK("__new_messages"."kind" in ('text', 'system', 'file', 'voice', 'video')),
	CONSTRAINT "messages_status_check" CHECK("__new_messages"."status" in ('visible', 'edited', 'deleted', 'redacted'))
);
--> statement-breakpoint
INSERT INTO `__new_messages`("id", "tenant_id", "conversation_id", "sender_id", "kind", "body", "reply_to_id", "forwarded_from_id", "media_id", "client_nonce", "status", "edited_at", "created_at") SELECT "id", "tenant_id", "conversation_id", "sender_id", "kind", "body", "reply_to_id", NULL, NULL, "client_nonce", "status", "edited_at", "created_at" FROM `messages`;--> statement-breakpoint
DROP TABLE `messages`;--> statement-breakpoint
ALTER TABLE `__new_messages` RENAME TO `messages`;--> statement-breakpoint
CREATE TABLE `receipts` (
	`tenant_id` text NOT NULL,
	`message_id` text NOT NULL,
	`user_id` text NOT NULL,
	`delivered_at` text,
	`read_at` text,
	PRIMARY KEY(`message_id`, `user_id`),
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `receipts` (`tenant_id`, `message_id`, `user_id`, `delivered_at`, `read_at`)
SELECT `tenant_id`, `message_id`, `user_id`, `delivered_at`, `read_at` FROM `__dchat_receipts_0004`;--> statement-breakpoint
CREATE INDEX `receipts_tenant_user_read_idx` ON `receipts` (`tenant_id`,`user_id`,`read_at`);--> statement-breakpoint
CREATE TABLE `message_reactions` (
	`tenant_id` text NOT NULL,
	`message_id` text NOT NULL,
	`user_id` text NOT NULL,
	`emoji` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`message_id`, `user_id`, `emoji`),
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "message_reactions_emoji_check" CHECK(length("message_reactions"."emoji") between 1 and 16)
);
--> statement-breakpoint
INSERT INTO `message_reactions` (`tenant_id`, `message_id`, `user_id`, `emoji`, `created_at`)
SELECT `tenant_id`, `message_id`, `user_id`, `emoji`, `created_at` FROM `__dchat_message_reactions_0004`;--> statement-breakpoint
CREATE INDEX `message_reactions_tenant_message_idx` ON `message_reactions` (`tenant_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `message_reactions_tenant_user_idx` ON `message_reactions` (`tenant_id`,`user_id`);--> statement-breakpoint
DROP TABLE `__dchat_receipts_0004`;--> statement-breakpoint
DROP TABLE `__dchat_message_reactions_0004`;--> statement-breakpoint
CREATE TABLE `message_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`message_id` text NOT NULL,
	`reporter_id` text NOT NULL,
	`reason` text NOT NULL,
	`details` text,
	`status` text DEFAULT 'open' NOT NULL,
	`resolution` text,
	`reviewed_by` text,
	`client_nonce` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`resolved_at` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reporter_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "message_reports_reason_check" CHECK("message_reports"."reason" in ('spam', 'harassment', 'sensitive', 'data_leak', 'other')),
	CONSTRAINT "message_reports_status_check" CHECK("message_reports"."status" in ('open', 'reviewing', 'resolved', 'dismissed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `message_reports_reporter_message_uidx` ON `message_reports` (`reporter_id`,`message_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `message_reports_nonce_uidx` ON `message_reports` (`tenant_id`,`reporter_id`,`client_nonce`);--> statement-breakpoint
CREATE INDEX `message_reports_tenant_status_created_idx` ON `message_reports` (`tenant_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `message_reports_conversation_idx` ON `message_reports` (`conversation_id`);--> statement-breakpoint
PRAGMA defer_foreign_keys=OFF;--> statement-breakpoint
CREATE INDEX `messages_tenant_conversation_created_idx` ON `messages` (`tenant_id`,`conversation_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `messages_reply_idx` ON `messages` (`reply_to_id`);--> statement-breakpoint
CREATE INDEX `messages_forwarded_from_idx` ON `messages` (`forwarded_from_id`);--> statement-breakpoint
CREATE INDEX `messages_media_idx` ON `messages` (`media_id`);--> statement-breakpoint
CREATE INDEX `messages_tenant_conversation_sender_status_idx` ON `messages` (`tenant_id`,`conversation_id`,`sender_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `messages_client_nonce_uidx` ON `messages` (`conversation_id`,`sender_id`,`client_nonce`);
