CREATE TABLE `asset_transfers` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`key` text NOT NULL,
	`state` text NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_asset_transfers_project` ON `asset_transfers` (`project_id`,`active`);--> statement-breakpoint
CREATE TABLE `project_deletions` (
	`project_id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`decision_id` text NOT NULL,
	`keys_json` text NOT NULL,
	`operations_json` text NOT NULL,
	`sessions_json` text NOT NULL,
	`state` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_project_deletions_pending` ON `project_deletions` (`state`,`owner_id`);--> statement-breakpoint
ALTER TABLE `projects` ADD `archived_at` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `deleted_at` text;--> statement-breakpoint
CREATE INDEX `idx_projects_active_page` ON `projects` (`owner_id`,`is_benchmark`,`archived_at`,`updated_at`,`id`);--> statement-breakpoint
ALTER TABLE `store_maintenance` ADD `reclamation_enabled` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TRIGGER project_delete_accept AFTER INSERT ON project_deletions BEGIN
  UPDATE projects SET deleted_at = NEW.created_at, execution_revoked_at = NEW.created_at,
    revision = revision + 1, mutation_id = NEW.decision_id, active_session_id = NULL
    WHERE id = NEW.project_id AND owner_id = NEW.owner_id AND deleted_at IS NULL;
  UPDATE composition_sessions SET status = 'cancelled', version = version + 1, lease_hash = NULL, lease_until = 0
    WHERE project_id = NEW.project_id AND status IN ('pending', 'active');
  UPDATE browser_operations SET status = 'interrupted', lease_until = 0
    WHERE session_id IN (SELECT id FROM composition_sessions WHERE project_id = NEW.project_id) AND status IN ('pending', 'claimed');
END;
--> statement-breakpoint
CREATE TRIGGER project_no_resurrection BEFORE INSERT ON projects WHEN EXISTS (SELECT 1 FROM project_deletions WHERE project_id = NEW.id) BEGIN
  SELECT RAISE(ABORT, 'Project was irreversibly deleted');
END;
--> statement-breakpoint
CREATE TRIGGER project_deleted_immutable BEFORE UPDATE ON projects WHEN OLD.deleted_at IS NOT NULL BEGIN
  SELECT RAISE(ABORT, 'Project was irreversibly deleted');
END;
--> statement-breakpoint
CREATE TRIGGER revision_delete_fence BEFORE INSERT ON revisions WHEN EXISTS (SELECT 1 FROM project_deletions WHERE project_id = NEW.project_id) BEGIN
  SELECT RAISE(ABORT, 'Project was irreversibly deleted');
END;
--> statement-breakpoint
CREATE TRIGGER asset_delete_fence BEFORE INSERT ON assets WHEN EXISTS (SELECT 1 FROM project_deletions WHERE project_id = NEW.project_id) BEGIN
  SELECT RAISE(ABORT, 'Project was irreversibly deleted');
END;
--> statement-breakpoint
CREATE TRIGGER session_delete_fence BEFORE INSERT ON composition_sessions WHEN EXISTS (SELECT 1 FROM project_deletions WHERE project_id = NEW.project_id) BEGIN
  SELECT RAISE(ABORT, 'Project was irreversibly deleted');
END;
--> statement-breakpoint
CREATE TRIGGER session_delete_update_fence BEFORE UPDATE ON composition_sessions WHEN NEW.status IN ('pending', 'active') AND EXISTS (SELECT 1 FROM project_deletions WHERE project_id = NEW.project_id) BEGIN
  SELECT RAISE(ABORT, 'Project was irreversibly deleted');
END;
--> statement-breakpoint
CREATE TRIGGER source_delete_fence BEFORE INSERT ON source_snapshots WHEN EXISTS (SELECT 1 FROM composition_sessions s JOIN project_deletions d ON d.project_id = s.project_id WHERE s.id = NEW.session_id) BEGIN
  SELECT RAISE(ABORT, 'Project was irreversibly deleted');
END;
--> statement-breakpoint
CREATE TRIGGER build_delete_fence BEFORE INSERT ON composition_builds WHEN EXISTS (SELECT 1 FROM composition_sessions s JOIN project_deletions d ON d.project_id = s.project_id WHERE s.id = NEW.session_id) BEGIN
  SELECT RAISE(ABORT, 'Project was irreversibly deleted');
END;
--> statement-breakpoint
CREATE TRIGGER event_delete_fence BEFORE INSERT ON session_events WHEN EXISTS (SELECT 1 FROM composition_sessions s JOIN project_deletions d ON d.project_id = s.project_id WHERE s.id = NEW.session_id) BEGIN
  SELECT RAISE(ABORT, 'Project was irreversibly deleted');
END;
