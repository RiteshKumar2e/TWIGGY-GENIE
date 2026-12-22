CREATE TABLE `group_order_items` (
	`id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL,
	`participant_name` text NOT NULL,
	`participant_user_id` text,
	`participant_key_hash` text,
	`dish_id` text NOT NULL,
	`quantity` integer NOT NULL,
	`added_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`group_id`) REFERENCES `group_orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`participant_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`dish_id`) REFERENCES `dishes`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "group_order_items_qty_ck" CHECK("group_order_items"."quantity" > 0)
);
--> statement-breakpoint
CREATE INDEX `group_order_items_group_idx` ON `group_order_items` (`group_id`);--> statement-breakpoint
CREATE TABLE `group_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`host_user_id` text NOT NULL,
	`restaurant_id` text NOT NULL,
	`share_code` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`host_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `group_orders_code_uq` ON `group_orders` (`share_code`);--> statement-breakpoint
CREATE INDEX `group_orders_host_idx` ON `group_orders` (`host_user_id`);