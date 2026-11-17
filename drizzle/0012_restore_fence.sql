ALTER TABLE `store_maintenance` ADD `reclamations_active` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TRIGGER store_freeze BEFORE UPDATE OF mutations_enabled ON store_maintenance
WHEN NEW.mutations_enabled = 0 AND OLD.mutations_enabled = 1 AND (
  OLD.reclamations_active > 0 OR EXISTS (SELECT 1 FROM asset_transfers WHERE active > 0)
  OR EXISTS (SELECT 1 FROM browser_operations WHERE active_uploads > 0 OR cleaned = -1)
  OR EXISTS (SELECT 1 FROM benchmark_deletions WHERE state <> 'complete'))
BEGIN SELECT RAISE(ABORT, 'Storage capture requires quiescent producers and reclamation'); END;
--> statement-breakpoint
CREATE TRIGGER restore_gate_projects_INSERT BEFORE INSERT ON projects WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_projects_UPDATE BEFORE UPDATE ON projects WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_projects_DELETE BEFORE DELETE ON projects WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_revisions_INSERT BEFORE INSERT ON revisions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_revisions_UPDATE BEFORE UPDATE ON revisions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_revisions_DELETE BEFORE DELETE ON revisions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_assets_INSERT BEFORE INSERT ON assets WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_assets_UPDATE BEFORE UPDATE ON assets WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_assets_DELETE BEFORE DELETE ON assets WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_composition_sessions_INSERT BEFORE INSERT ON composition_sessions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_composition_sessions_UPDATE BEFORE UPDATE ON composition_sessions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_composition_sessions_DELETE BEFORE DELETE ON composition_sessions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_source_snapshots_INSERT BEFORE INSERT ON source_snapshots WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_source_snapshots_UPDATE BEFORE UPDATE ON source_snapshots WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_source_snapshots_DELETE BEFORE DELETE ON source_snapshots WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_composition_builds_INSERT BEFORE INSERT ON composition_builds WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_composition_builds_UPDATE BEFORE UPDATE ON composition_builds WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_composition_builds_DELETE BEFORE DELETE ON composition_builds WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_session_events_INSERT BEFORE INSERT ON session_events WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_session_events_UPDATE BEFORE UPDATE ON session_events WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_session_events_DELETE BEFORE DELETE ON session_events WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_session_summaries_INSERT BEFORE INSERT ON session_summaries WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_session_summaries_UPDATE BEFORE UPDATE ON session_summaries WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_session_summaries_DELETE BEFORE DELETE ON session_summaries WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_browser_operations_INSERT BEFORE INSERT ON browser_operations WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_browser_operations_UPDATE BEFORE UPDATE ON browser_operations WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_browser_operations_DELETE BEFORE DELETE ON browser_operations WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_asset_transfers_INSERT BEFORE INSERT ON asset_transfers WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_asset_transfers_UPDATE BEFORE UPDATE ON asset_transfers WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_asset_transfers_DELETE BEFORE DELETE ON asset_transfers WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_project_deletions_INSERT BEFORE INSERT ON project_deletions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_project_deletions_UPDATE BEFORE UPDATE ON project_deletions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_project_deletions_DELETE BEFORE DELETE ON project_deletions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_benchmark_campaigns_INSERT BEFORE INSERT ON benchmark_campaigns WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_benchmark_campaigns_UPDATE BEFORE UPDATE ON benchmark_campaigns WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_benchmark_campaigns_DELETE BEFORE DELETE ON benchmark_campaigns WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_benchmark_runs_INSERT BEFORE INSERT ON benchmark_runs WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_benchmark_runs_UPDATE BEFORE UPDATE ON benchmark_runs WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_benchmark_runs_DELETE BEFORE DELETE ON benchmark_runs WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_benchmark_deletions_INSERT BEFORE INSERT ON benchmark_deletions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_benchmark_deletions_UPDATE BEFORE UPDATE ON benchmark_deletions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;

--> statement-breakpoint
CREATE TRIGGER restore_gate_benchmark_deletions_DELETE BEFORE DELETE ON benchmark_deletions WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id = 1), 0) <> 1 BEGIN SELECT RAISE(ABORT, 'Storage is offline for verified recovery'); END;
