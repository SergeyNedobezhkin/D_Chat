CREATE TABLE `contacts` (
	`tenant_id` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`contact_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`owner_user_id`, `contact_user_id`),
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`contact_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "contacts_not_self_check" CHECK("contacts"."owner_user_id" <> "contacts"."contact_user_id")
);
--> statement-breakpoint
CREATE INDEX `contacts_tenant_owner_idx` ON `contacts` (`tenant_id`,`owner_user_id`);--> statement-breakpoint
CREATE INDEX `contacts_tenant_contact_idx` ON `contacts` (`tenant_id`,`contact_user_id`);