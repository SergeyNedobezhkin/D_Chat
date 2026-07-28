CREATE TABLE `call_events` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`call_id` text NOT NULL,
	`from_user_id` text,
	`to_user_id` text,
	`event_type` text NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL,
	FOREIGN KEY (`call_id`) REFERENCES `calls`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`from_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`to_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "call_events_type_check" CHECK("call_events"."event_type" in ('call.started', 'participant.joined', 'call.ended', 'signal.offer', 'signal.answer', 'signal.ice'))
);
--> statement-breakpoint
CREATE INDEX `call_events_tenant_call_cursor_idx` ON `call_events` (`tenant_id`,`call_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `call_events_expiry_idx` ON `call_events` (`expires_at`);--> statement-breakpoint
CREATE INDEX `call_events_recipient_idx` ON `call_events` (`tenant_id`,`to_user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `call_participants` (
	`tenant_id` text NOT NULL,
	`call_id` text NOT NULL,
	`user_id` text NOT NULL,
	`state` text NOT NULL,
	`active_key` text DEFAULT 'active',
	`joined_at` text,
	`left_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`call_id`, `user_id`),
	FOREIGN KEY (`call_id`) REFERENCES `calls`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "call_participants_state_check" CHECK("call_participants"."state" in ('invited', 'joined', 'left')),
	CONSTRAINT "call_participants_active_key_check" CHECK((("call_participants"."state" in ('invited', 'joined') and "call_participants"."active_key" = 'active') or ("call_participants"."state" = 'left' and "call_participants"."active_key" is null)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `call_participants_user_active_uidx` ON `call_participants` (`tenant_id`,`user_id`,`active_key`);--> statement-breakpoint
CREATE INDEX `call_participants_call_idx` ON `call_participants` (`tenant_id`,`call_id`);--> statement-breakpoint
CREATE TABLE `calls` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`created_by` text NOT NULL,
	`mode` text NOT NULL,
	`status` text DEFAULT 'ringing' NOT NULL,
	`active_key` text DEFAULT 'active',
	`client_nonce` text NOT NULL,
	`request_hash` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`joined_at` text,
	`ended_at` text,
	`expires_at` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "calls_mode_check" CHECK("calls"."mode" in ('audio', 'video')),
	CONSTRAINT "calls_status_check" CHECK("calls"."status" in ('ringing', 'active', 'ended', 'expired')),
	CONSTRAINT "calls_active_key_check" CHECK((("calls"."status" in ('ringing', 'active') and "calls"."active_key" = 'active') or ("calls"."status" in ('ended', 'expired') and "calls"."active_key" is null)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calls_conversation_active_uidx` ON `calls` (`tenant_id`,`conversation_id`,`active_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `calls_creator_nonce_uidx` ON `calls` (`tenant_id`,`created_by`,`client_nonce`);--> statement-breakpoint
CREATE INDEX `calls_tenant_status_expiry_idx` ON `calls` (`tenant_id`,`status`,`expires_at`);