CREATE TABLE `conversation_notification_preferences` (
	`tenant_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`user_id` text NOT NULL,
	`mode` text DEFAULT 'all' NOT NULL,
	`call_notifications` integer DEFAULT true NOT NULL,
	`muted_until` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`conversation_id`, `user_id`),
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "conversation_notification_preferences_mode_check" CHECK("conversation_notification_preferences"."mode" in ('all', 'mentions', 'muted')),
	CONSTRAINT "conversation_notification_preferences_calls_check" CHECK("conversation_notification_preferences"."call_notifications" in (0, 1))
);
--> statement-breakpoint
CREATE INDEX `conversation_notification_preferences_tenant_user_idx` ON `conversation_notification_preferences` (`tenant_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `conversation_notification_preferences_conversation_idx` ON `conversation_notification_preferences` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `notification_preferences` (
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`push_enabled` integer DEFAULT true NOT NULL,
	`message_notifications` integer DEFAULT true NOT NULL,
	`call_notifications` integer DEFAULT true NOT NULL,
	`show_previews` integer DEFAULT false NOT NULL,
	`sound_enabled` integer DEFAULT true NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`tenant_id`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "notification_preferences_booleans_check" CHECK("notification_preferences"."push_enabled" in (0, 1)
        and "notification_preferences"."message_notifications" in (0, 1)
        and "notification_preferences"."call_notifications" in (0, 1)
        and "notification_preferences"."show_previews" in (0, 1)
        and "notification_preferences"."sound_enabled" in (0, 1))
);
--> statement-breakpoint
CREATE INDEX `notification_preferences_user_idx` ON `notification_preferences` (`user_id`);--> statement-breakpoint
CREATE TABLE `push_subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`endpoint` text NOT NULL,
	`endpoint_hash` text NOT NULL,
	`p256dh_key` text NOT NULL,
	`auth_key` text NOT NULL,
	`expiration_time_ms` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "push_subscriptions_endpoint_length_check" CHECK(length("push_subscriptions"."endpoint") between 12 and 2048),
	CONSTRAINT "push_subscriptions_endpoint_hash_length_check" CHECK(length("push_subscriptions"."endpoint_hash") = 64),
	CONSTRAINT "push_subscriptions_p256dh_length_check" CHECK(length("push_subscriptions"."p256dh_key") = 87),
	CONSTRAINT "push_subscriptions_auth_length_check" CHECK(length("push_subscriptions"."auth_key") = 22)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `push_subscriptions_endpoint_hash_uidx` ON `push_subscriptions` (`endpoint_hash`);--> statement-breakpoint
CREATE INDEX `push_subscriptions_tenant_user_updated_idx` ON `push_subscriptions` (`tenant_id`,`user_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `push_subscriptions_expiration_idx` ON `push_subscriptions` (`expiration_time_ms`);