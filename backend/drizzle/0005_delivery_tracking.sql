CREATE TABLE `delivery_tracking` (
	`order_id` text PRIMARY KEY NOT NULL,
	`dest_lat` real,
	`dest_lng` real,
	`dest_source` text NOT NULL,
	`route_json` text,
	`route_source` text NOT NULL,
	`route_distance_m` integer,
	`route_error` text,
	`route_attempted_at` integer,
	`last_lat` real,
	`last_lng` real,
	`last_progress` real,
	`last_update_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade
);
