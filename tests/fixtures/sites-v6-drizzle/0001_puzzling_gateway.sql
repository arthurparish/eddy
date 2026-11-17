CREATE TABLE `composition_builds` (
  `id` text PRIMARY KEY NOT NULL,
  `session_id` text NOT NULL,
  `source_revision` integer NOT NULL,
  `source_hash` text NOT NULL,
  `document` text NOT NULL,
  `document_hash` text NOT NULL,
  `created_at` text NOT NULL,
  FOREIGN KEY (`session_id`) REFERENCES `composition_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `composition_sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `project_id` text NOT NULL,
  `status` text NOT NULL,
  `version` integer NOT NULL,
  `lease_hash` text,
  `lease_until` integer NOT NULL,
  `data` text NOT NULL,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_sessions_project` ON `composition_sessions` (`project_id`);--> statement-breakpoint
CREATE TABLE `source_snapshots` (
  `session_id` text NOT NULL,
  `revision` integer NOT NULL,
  `files` text NOT NULL,
  `hash` text NOT NULL,
  `created_at` text NOT NULL,
  PRIMARY KEY(`session_id`, `revision`),
  FOREIGN KEY (`session_id`) REFERENCES `composition_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `projects` ADD `active_session_id` text;
