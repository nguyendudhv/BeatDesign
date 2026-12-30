CREATE TABLE `generation_queue` (
	`project_id` text NOT NULL,
	`card_id` text NOT NULL,
	`input_key` text NOT NULL,
	`is_requested` integer DEFAULT false NOT NULL,
	`position` integer NOT NULL,
	`command_id` text,
	`sent_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`project_id`, `card_id`),
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade
);
