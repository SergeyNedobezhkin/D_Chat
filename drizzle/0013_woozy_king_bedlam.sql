CREATE TABLE `user_conversation_pins` (
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`position` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`user_id`, `conversation_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "user_conversation_pins_position_check" CHECK("user_conversation_pins"."position" between 0 and 7)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_conversation_pins_user_position_uidx` ON `user_conversation_pins` (`tenant_id`,`user_id`,`position`);--> statement-breakpoint
CREATE INDEX `user_conversation_pins_tenant_user_idx` ON `user_conversation_pins` (`tenant_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `user_conversation_pins_conversation_idx` ON `user_conversation_pins` (`conversation_id`);