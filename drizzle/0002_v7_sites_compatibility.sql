ALTER TABLE `projects` ADD COLUMN `context_json` text NOT NULL DEFAULT '{"projectBrief":null,"hardConstraints":{},"brandContext":null}';
--> statement-breakpoint
ALTER TABLE `revisions` ADD COLUMN `source_files` text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `session_events` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `session_id` text NOT NULL,
  `at` text NOT NULL,
  `event` text NOT NULL,
  `source_revision` integer NOT NULL,
  `build_id` text,
  `details` text NOT NULL,
  FOREIGN KEY (`session_id`) REFERENCES `composition_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `store_generation` (`generation` integer PRIMARY KEY NOT NULL);
--> statement-breakpoint
INSERT OR IGNORE INTO `store_generation` (`generation`) VALUES (1);
