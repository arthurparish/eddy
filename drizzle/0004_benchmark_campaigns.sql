CREATE TABLE `benchmark_campaigns` (
  `id` text PRIMARY KEY NOT NULL,
  `owner_id` text NOT NULL,
  `name` text NOT NULL,
  `type` text NOT NULL,
  `cases_json` text NOT NULL,
  `repeats` integer NOT NULL,
  `host_model` text,
  `notes` text NOT NULL DEFAULT '',
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_benchmark_campaigns_owner` ON `benchmark_campaigns` (`owner_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE `benchmark_runs` (
  `id` text PRIMARY KEY NOT NULL,
  `campaign_id` text NOT NULL,
  `blind_id` text NOT NULL,
  `brief_id` text NOT NULL,
  `repeat` integer NOT NULL,
  `project_id` text NOT NULL,
  `session_id` text NOT NULL,
  `baseline_document_hash` text,
  `baseline_source_hash` text,
  `evaluation_json` text,
  FOREIGN KEY (`campaign_id`) REFERENCES `benchmark_campaigns`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`session_id`) REFERENCES `composition_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_benchmark_runs_campaign` ON `benchmark_runs` (`campaign_id`);
