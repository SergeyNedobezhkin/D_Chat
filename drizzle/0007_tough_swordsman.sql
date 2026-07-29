ALTER TABLE `users` ADD COLUMN `avatar_object_key` text;--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `job_title` text;--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `bio` text;--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `presence_state` text DEFAULT 'available' NOT NULL
  CHECK (`presence_state` in ('available', 'focus', 'away', 'dnd'));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `status_emoji` text;--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `status_text` text;--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `status_expires_at` text;--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `accent_color` text DEFAULT 'sapphire' NOT NULL
  CHECK (`accent_color` in ('sapphire', 'emerald', 'amethyst', 'coral', 'champagne'));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `profile_badge` text DEFAULT 'none' NOT NULL
  CHECK (`profile_badge` in ('none', 'expert', 'leader', 'creator', 'trusted'));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `chat_density` text DEFAULT 'comfortable' NOT NULL
  CHECK (`chat_density` in ('comfortable', 'compact'));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `chat_wallpaper` text DEFAULT 'midnight' NOT NULL
  CHECK (`chat_wallpaper` in ('midnight', 'graphite', 'aurora', 'plain'));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `motion_enabled` integer DEFAULT 1 NOT NULL
  CHECK (`motion_enabled` in (0, 1));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `enter_to_send` integer DEFAULT 1 NOT NULL
  CHECK (`enter_to_send` in (0, 1));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `show_message_preview` integer DEFAULT 1 NOT NULL
  CHECK (`show_message_preview` in (0, 1));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `call_noise_suppression` integer DEFAULT 1 NOT NULL
  CHECK (`call_noise_suppression` in (0, 1));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `call_auto_gain` integer DEFAULT 1 NOT NULL
  CHECK (`call_auto_gain` in (0, 1));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `call_hd_video` integer DEFAULT 1 NOT NULL
  CHECK (`call_hd_video` in (0, 1));--> statement-breakpoint
ALTER TABLE `users` ADD COLUMN `call_mirror_video` integer DEFAULT 1 NOT NULL
  CHECK (`call_mirror_video` in (0, 1));
