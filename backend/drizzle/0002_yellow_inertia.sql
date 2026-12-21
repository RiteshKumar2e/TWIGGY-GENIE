ALTER TABLE `dishes` ADD `description` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `dishes` ADD `category` text DEFAULT 'Uncategorized' NOT NULL;--> statement-breakpoint
ALTER TABLE `dishes` ADD `is_active` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `restaurants` ADD `is_active` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `restaurants` ADD `address` text;--> statement-breakpoint
ALTER TABLE `restaurants` ADD `prep_minutes` integer;--> statement-breakpoint