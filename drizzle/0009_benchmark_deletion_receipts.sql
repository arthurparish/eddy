CREATE TABLE `benchmark_deletions` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`campaign_id` text NOT NULL,
	`project_id` text,
	`session_id` text,
	`keys_json` text NOT NULL,
	`operations_json` text NOT NULL,
	`state` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_benchmark_deletions_campaign` ON `benchmark_deletions` (`owner_id`,`campaign_id`,`state`);--> statement-breakpoint
ALTER TABLE `benchmark_campaigns` ADD `disposable` integer DEFAULT 0 NOT NULL;