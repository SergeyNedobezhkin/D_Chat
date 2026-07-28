CREATE INDEX `call_events_tenant_expiry_idx` ON `call_events` (`tenant_id`,`expires_at`);--> statement-breakpoint
CREATE INDEX `calls_active_expiry_idx` ON `calls` (`active_key`,`expires_at`);--> statement-breakpoint
CREATE INDEX `calls_tenant_active_expiry_idx` ON `calls` (`tenant_id`,`active_key`,`expires_at`);