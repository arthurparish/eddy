ALTER TABLE `composition_sessions` ADD `request_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_sessions_request_key` ON `composition_sessions` (`owner_id`,`request_key`);--> statement-breakpoint
ALTER TABLE `projects` ADD `committed_revision` integer;--> statement-breakpoint
ALTER TABLE `projects` ADD `working_revision` integer;--> statement-breakpoint
ALTER TABLE `revisions` ADD `kind` text DEFAULT 'unclassified' NOT NULL;
--> statement-breakpoint
UPDATE projects SET working_revision = NULLIF(revision, 0);
--> statement-breakpoint
-- Only exact completion provenance proves a historical publication. Editor labels prove nothing.
UPDATE revisions SET kind = 'agent' WHERE EXISTS (
  SELECT 1 FROM composition_sessions s JOIN session_events e ON e.session_id = s.id AND e.event = 'complete'
  JOIN composition_builds b ON b.session_id = s.id AND b.id = e.build_id
  JOIN source_snapshots src ON src.session_id = s.id AND src.revision = b.source_revision
  WHERE s.project_id = revisions.project_id AND s.status = 'completed'
  AND e.source_revision = b.source_revision AND b.source_hash = src.hash
  AND json_extract(s.data, '$.buildId') = b.id AND json_extract(s.data, '$.sourceRevision') = src.revision
  AND json_extract(e.details, '$.projectRevision') = revisions.revision
  AND b.document = revisions.document AND src.files = revisions.source_files
);
--> statement-breakpoint
UPDATE projects SET committed_revision = (SELECT MAX(revision) FROM revisions WHERE project_id = projects.id AND kind = 'agent');
--> statement-breakpoint
CREATE INDEX idx_revisions_history ON revisions(project_id, revision) WHERE kind <> 'checkpoint';
