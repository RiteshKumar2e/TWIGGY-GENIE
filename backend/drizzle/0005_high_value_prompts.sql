CREATE TABLE `high_value_prompts` (
	`confirmation_id` text PRIMARY KEY NOT NULL,
	`prompted_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`confirmation_id`) REFERENCES `order_confirmations`(`id`) ON UPDATE no action ON DELETE cascade
);
