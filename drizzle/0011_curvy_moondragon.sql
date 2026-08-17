CREATE TABLE `notification_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`recipient_user_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`actor_user_id` text,
	`event_kind` text NOT NULL,
	`entity_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`available_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`locked_at` text,
	`lock_token` text,
	`processed_at` text,
	`last_error_code` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`recipient_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "notification_outbox_event_kind_check" CHECK("notification_outbox"."event_kind" in ('message', 'call')),
	CONSTRAINT "notification_outbox_status_check" CHECK("notification_outbox"."status" in ('pending', 'processing', 'processed', 'failed')),
	CONSTRAINT "notification_outbox_attempts_check" CHECK("notification_outbox"."attempts" between 0 and 10),
	CONSTRAINT "notification_outbox_actor_recipient_check" CHECK("notification_outbox"."actor_user_id" is null or "notification_outbox"."actor_user_id" <> "notification_outbox"."recipient_user_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notification_outbox_event_recipient_uidx` ON `notification_outbox` (`event_kind`,`entity_id`,`recipient_user_id`);--> statement-breakpoint
CREATE INDEX `notification_outbox_dispatch_idx` ON `notification_outbox` (`status`,`available_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `notification_outbox_lock_idx` ON `notification_outbox` (`status`,`locked_at`);--> statement-breakpoint
CREATE INDEX `notification_outbox_recipient_idx` ON `notification_outbox` (`tenant_id`,`recipient_user_id`,`created_at`);