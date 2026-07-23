CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`actor_id` text,
	`action` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`conversation_id` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`occurred_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `audit_log_tenant_occurred_idx` ON `audit_log` (`tenant_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `audit_log_entity_idx` ON `audit_log` (`tenant_id`,`entity_type`,`entity_id`);--> statement-breakpoint
CREATE TABLE `conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`avatar_url` text,
	`status` text DEFAULT 'active' NOT NULL,
	`security_level` text DEFAULT 'standard' NOT NULL,
	`created_by` text,
	`crm_entity_type` text,
	`crm_entity_id` text,
	`last_message_at` text,
	`last_message_preview` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "conversations_kind_check" CHECK("conversations"."kind" in ('direct', 'group', 'channel', 'customer')),
	CONSTRAINT "conversations_status_check" CHECK("conversations"."status" in ('active', 'archived', 'locked')),
	CONSTRAINT "conversations_security_level_check" CHECK("conversations"."security_level" in ('standard', 'confidential', 'restricted'))
);
--> statement-breakpoint
CREATE INDEX `conversations_tenant_last_message_idx` ON `conversations` (`tenant_id`,`last_message_at`);--> statement-breakpoint
CREATE INDEX `conversations_crm_idx` ON `conversations` (`tenant_id`,`crm_entity_type`,`crm_entity_id`);--> statement-breakpoint
CREATE TABLE `crm_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`aggregate_type` text NOT NULL,
	`aggregate_id` text NOT NULL,
	`event_type` text NOT NULL,
	`payload_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`available_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`locked_at` text,
	`processed_at` text,
	`last_error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "crm_outbox_status_check" CHECK("crm_outbox"."status" in ('pending', 'processing', 'processed', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `crm_outbox_dispatch_idx` ON `crm_outbox` (`status`,`available_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `crm_outbox_tenant_aggregate_idx` ON `crm_outbox` (`tenant_id`,`aggregate_type`,`aggregate_id`);--> statement-breakpoint
CREATE TABLE `members` (
	`tenant_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`can_post` integer DEFAULT true NOT NULL,
	`joined_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`conversation_id`, `user_id`),
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "members_role_check" CHECK("members"."role" in ('owner', 'admin', 'member', 'guest')),
	CONSTRAINT "members_can_post_check" CHECK("members"."can_post" in (0, 1))
);
--> statement-breakpoint
CREATE INDEX `members_tenant_user_idx` ON `members` (`tenant_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `members_conversation_idx` ON `members` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`sender_id` text NOT NULL,
	`kind` text DEFAULT 'text' NOT NULL,
	`body` text NOT NULL,
	`reply_to_id` text,
	`client_nonce` text,
	`status` text DEFAULT 'visible' NOT NULL,
	`edited_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sender_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`reply_to_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "messages_kind_check" CHECK("messages"."kind" in ('text', 'system', 'file', 'voice')),
	CONSTRAINT "messages_status_check" CHECK("messages"."status" in ('visible', 'edited', 'deleted', 'redacted'))
);
--> statement-breakpoint
CREATE INDEX `messages_tenant_conversation_created_idx` ON `messages` (`tenant_id`,`conversation_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `messages_reply_idx` ON `messages` (`reply_to_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `messages_client_nonce_uidx` ON `messages` (`conversation_id`,`sender_id`,`client_nonce`);--> statement-breakpoint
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
CREATE INDEX `receipts_tenant_user_read_idx` ON `receipts` (`tenant_id`,`user_id`,`read_at`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`email` text NOT NULL,
	`display_name` text NOT NULL,
	`avatar_url` text,
	`role` text DEFAULT 'member' NOT NULL,
	`account_type` text DEFAULT 'internal' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`last_seen_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "users_role_check" CHECK("users"."role" in ('owner', 'admin', 'manager', 'member', 'auditor', 'guest')),
	CONSTRAINT "users_account_type_check" CHECK("users"."account_type" in ('internal', 'customer')),
	CONSTRAINT "users_status_check" CHECK("users"."status" in ('active', 'invited', 'disabled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_uidx` ON `users` (`email`);--> statement-breakpoint
CREATE INDEX `users_tenant_idx` ON `users` (`tenant_id`);--> statement-breakpoint
CREATE INDEX `users_tenant_status_idx` ON `users` (`tenant_id`,`status`);