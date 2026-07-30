ALTER TABLE `conversations`
ADD COLUMN `room_type` text DEFAULT 'chat' NOT NULL
CHECK (`room_type` in ('chat', 'meeting'));--> statement-breakpoint
UPDATE `conversations`
SET `room_type` = 'meeting'
WHERE `kind` = 'customer';
