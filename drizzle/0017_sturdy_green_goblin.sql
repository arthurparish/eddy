CREATE TABLE `comparison_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`creator_email` text NOT NULL,
	`request_id` text NOT NULL,
	`name` text NOT NULL,
	`state` text NOT NULL,
	`definition` text NOT NULL,
	`input_hash` text,
	`assets_project_id` text NOT NULL,
	`application` text NOT NULL,
	`runner_hash` text,
	`runner_until` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`assets_project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_comparison_request` ON `comparison_batches` (`owner_id`,`request_id`);--> statement-breakpoint
CREATE INDEX `idx_comparison_owner` ON `comparison_batches` (`owner_id`,`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `comparison_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text NOT NULL,
	`slot` integer NOT NULL,
	`group_index` integer NOT NULL,
	`repeat` integer NOT NULL,
	`session_id` text NOT NULL,
	`project_id` text NOT NULL,
	`inputs` text NOT NULL,
	`input_hash` text NOT NULL,
	`asset_manifest` text NOT NULL,
	`run_hash` text,
	`execution` text,
	`error` text,
	`favourite` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`batch_id`) REFERENCES `comparison_batches`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`session_id`) REFERENCES `composition_sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_comparison_slot` ON `comparison_runs` (`batch_id`,`slot`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_comparison_session` ON `comparison_runs` (`session_id`);