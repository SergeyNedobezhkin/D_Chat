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
CREATE INDEX `message_reactions_tenant_message_idx` ON `message_reactions` (`tenant_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `message_reactions_tenant_user_idx` ON `message_reactions` (`tenant_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `operation_requests` (
	`tenant_id` text NOT NULL,
	`actor_id` text NOT NULL,
	`scope` text NOT NULL,
	`client_nonce` text NOT NULL,
	`request_hash` text NOT NULL,
	`entity_id` text NOT NULL,
	`outbox_event_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL,
	PRIMARY KEY(`tenant_id`, `actor_id`, `scope`, `client_nonce`),
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "operation_requests_scope_check" CHECK(length("operation_requests"."scope") between 1 and 160),
	CONSTRAINT "operation_requests_nonce_check" CHECK(length("operation_requests"."client_nonce") between 8 and 100)
);
--> statement-breakpoint
CREATE INDEX `operation_requests_expiry_idx` ON `operation_requests` (`tenant_id`,`expires_at`);--> statement-breakpoint
CREATE INDEX `messages_tenant_conversation_sender_status_idx` ON `messages` (`tenant_id`,`conversation_id`,`sender_id`,`status`);