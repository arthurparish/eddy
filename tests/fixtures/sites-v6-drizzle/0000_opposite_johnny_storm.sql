CREATE TABLE `assets` (
  `id` text PRIMARY KEY NOT NULL,
  `project_id` text NOT NULL,
  `filename` text NOT NULL,
  `content_type` text NOT NULL,
  `size` integer NOT NULL,
  `created_at` text NOT NULL,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_assets_project` ON `assets` (`project_id`);--> statement-breakpoint
CREATE TABLE `projects` (
  `id` text PRIMARY KEY NOT NULL,
  `owner_id` text NOT NULL,
  `title` text NOT NULL,
  `revision` integer NOT NULL,
  `mutation_id` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_projects_owner_updated` ON `projects` (`owner_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `revisions` (
  `project_id` text NOT NULL,
  `revision` integer NOT NULL,
  `document` text NOT NULL,
  `label` text NOT NULL,
  `created_at` text NOT NULL,
  PRIMARY KEY(`project_id`, `revision`),
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
