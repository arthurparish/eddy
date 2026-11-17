CREATE TABLE `store_maintenance` (
	`id` integer PRIMARY KEY NOT NULL,
	`mutations_enabled` integer DEFAULT 1 NOT NULL,
	`retention_enabled` integer DEFAULT 0 NOT NULL,
	`restore_evidence` text
);
--> statement-breakpoint
ALTER TABLE `composition_sessions` ADD `retention_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `revisions` ADD `source_format` text DEFAULT 'inline' NOT NULL;--> statement-breakpoint
ALTER TABLE `revisions` ADD `source_session_id` text;--> statement-breakpoint
ALTER TABLE `revisions` ADD `source_revision` integer;--> statement-breakpoint
ALTER TABLE `revisions` ADD `document_build_id` text;
--> statement-breakpoint
INSERT INTO store_maintenance (id) VALUES (1);
--> statement-breakpoint
CREATE VIEW revision_contents AS SELECT r.project_id, r.revision, COALESCE(b.document, r.document) document,
  COALESCE(r.source_files, src.files) source_files, r.source_format
  FROM revisions r LEFT JOIN composition_builds b ON b.id = r.document_build_id
  LEFT JOIN source_snapshots src ON src.session_id = r.source_session_id AND src.revision = r.source_revision;
--> statement-breakpoint
CREATE INDEX idx_revisions_checkpoints ON revisions (project_id, revision) WHERE kind = 'checkpoint';
--> statement-breakpoint
CREATE INDEX idx_revisions_source_root ON revisions (source_session_id, source_revision);
--> statement-breakpoint
CREATE INDEX idx_revisions_build_root ON revisions (document_build_id);
--> statement-breakpoint
CREATE INDEX idx_revisions_compaction ON revisions (project_id, revision) WHERE kind IN ('manual', 'agent') AND ((source_format = 'generated-v1' AND json_type(source_files, '$."baseline.json"') = 'text') OR (document_build_id IS NOT NULL AND document <> 'null') OR (source_session_id IS NOT NULL AND source_files IS NOT NULL));
