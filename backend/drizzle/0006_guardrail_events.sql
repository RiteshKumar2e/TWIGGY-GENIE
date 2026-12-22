CREATE TABLE `guardrail_events` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`code` text NOT NULL,
	`channel` text NOT NULL,
	`tool` text,
	`message` text NOT NULL,
	`details_json` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `guardrail_events_created_idx` ON `guardrail_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `guardrail_events_code_idx` ON `guardrail_events` (`code`,`created_at`);