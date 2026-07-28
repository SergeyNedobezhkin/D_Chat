CREATE TABLE `auth_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_subject` text NOT NULL,
	`password_hash` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_login_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "auth_accounts_provider_check" CHECK("auth_accounts"."provider" in ('local', 'github', 'google')),
	CONSTRAINT "auth_accounts_password_check" CHECK((("auth_accounts"."provider" = 'local' and "auth_accounts"."password_hash" is not null) or ("auth_accounts"."provider" != 'local' and "auth_accounts"."password_hash" is null)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_accounts_provider_subject_uidx` ON `auth_accounts` (`provider`,`provider_subject`);--> statement-breakpoint
CREATE UNIQUE INDEX `auth_accounts_user_provider_uidx` ON `auth_accounts` (`user_id`,`provider`);--> statement-breakpoint
CREATE INDEX `auth_accounts_user_idx` ON `auth_accounts` (`user_id`);--> statement-breakpoint
CREATE TABLE `auth_rate_limits` (
	`bucket_hash` text NOT NULL,
	`window_start` integer NOT NULL,
	`request_count` integer DEFAULT 1 NOT NULL,
	`expires_at` text NOT NULL,
	PRIMARY KEY(`bucket_hash`, `window_start`),
	CONSTRAINT "auth_rate_limits_count_check" CHECK("auth_rate_limits"."request_count" > 0)
);
--> statement-breakpoint
CREATE INDEX `auth_rate_limits_expiry_idx` ON `auth_rate_limits` (`expires_at`);--> statement-breakpoint
CREATE TABLE `auth_requests` (
	`scope` text NOT NULL,
	`nonce_hash` text NOT NULL,
	`request_hash` text NOT NULL,
	`result_user_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL,
	PRIMARY KEY(`scope`, `nonce_hash`),
	FOREIGN KEY (`result_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `auth_requests_expiry_idx` ON `auth_requests` (`expires_at`);--> statement-breakpoint
CREATE TABLE `auth_sessions` (
	`session_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`user_agent_hash` text,
	`ip_hash` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_seen_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL,
	`revoked_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `auth_sessions_user_idx` ON `auth_sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `auth_sessions_expiry_idx` ON `auth_sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `oauth_flows` (
	`state_hash` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`verifier_ciphertext` text NOT NULL,
	`return_to` text DEFAULT '/' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL,
	`used_at` text,
	CONSTRAINT "oauth_flows_provider_check" CHECK("oauth_flows"."provider" in ('github', 'google'))
);
--> statement-breakpoint
CREATE INDEX `oauth_flows_expiry_idx` ON `oauth_flows` (`expires_at`);