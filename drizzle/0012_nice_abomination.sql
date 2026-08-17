CREATE TABLE `conversation_pins` (
	`tenant_id` text NOT NULL,
	`conversation_id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`pinned_by` text NOT NULL,
	`pinned_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`pinned_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `conversation_pins_tenant_idx` ON `conversation_pins` (`tenant_id`,`conversation_id`);--> statement-breakpoint
CREATE INDEX `conversation_pins_message_idx` ON `conversation_pins` (`tenant_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `conversation_pins_actor_idx` ON `conversation_pins` (`tenant_id`,`pinned_by`);