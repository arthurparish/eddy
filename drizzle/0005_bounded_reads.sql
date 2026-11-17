ALTER TABLE composition_sessions ADD COLUMN owner_id text;
--> statement-breakpoint
ALTER TABLE composition_sessions ADD COLUMN started_at text;
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN is_benchmark integer NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE composition_sessions SET owner_id = (SELECT owner_id FROM projects WHERE id = project_id), started_at = COALESCE(json_extract(data, '$.startedAt'), updated_at);
--> statement-breakpoint
CREATE INDEX idx_sessions_owner_started ON composition_sessions (owner_id, started_at, id);
--> statement-breakpoint
CREATE INDEX idx_sessions_project_started ON composition_sessions (project_id, started_at, id);
--> statement-breakpoint
CREATE INDEX idx_benchmark_runs_project ON benchmark_runs (project_id);
--> statement-breakpoint
UPDATE projects SET is_benchmark = 1 WHERE EXISTS (SELECT 1 FROM benchmark_runs WHERE project_id = projects.id);
--> statement-breakpoint
CREATE TRIGGER benchmark_project_insert AFTER INSERT ON benchmark_runs BEGIN
  UPDATE projects SET is_benchmark = 1 WHERE id = NEW.project_id;
END;
--> statement-breakpoint
CREATE TRIGGER benchmark_project_delete AFTER DELETE ON benchmark_runs BEGIN
  UPDATE projects SET is_benchmark = EXISTS (SELECT 1 FROM benchmark_runs WHERE project_id = OLD.project_id) WHERE id = OLD.project_id;
END;
--> statement-breakpoint
CREATE INDEX idx_benchmark_runs_campaign_order ON benchmark_runs (campaign_id, brief_id, repeat, id);
--> statement-breakpoint
CREATE INDEX idx_events_session_order ON session_events (session_id, id);
--> statement-breakpoint
CREATE INDEX idx_events_build_failure ON session_events (session_id, build_id, event);
--> statement-breakpoint
CREATE INDEX idx_builds_session_order ON composition_builds (session_id, created_at, id);
--> statement-breakpoint
CREATE INDEX idx_projects_owner_page ON projects (owner_id, is_benchmark, updated_at, id);
--> statement-breakpoint
CREATE INDEX idx_campaigns_owner_page ON benchmark_campaigns (owner_id, created_at, id);
--> statement-breakpoint
DROP INDEX idx_projects_owner_updated;
--> statement-breakpoint
DROP INDEX idx_sessions_project;
--> statement-breakpoint
DROP INDEX idx_benchmark_campaigns_owner;
--> statement-breakpoint
DROP INDEX idx_benchmark_runs_campaign;
--> statement-breakpoint
CREATE TABLE session_summaries (
  session_id text PRIMARY KEY NOT NULL,
  first_at text, last_at text, terminal_at text, terminal_event text,
  event_count integer NOT NULL DEFAULT 0, counts text NOT NULL DEFAULT '{}',
  wrote integer NOT NULL DEFAULT 0, built integer NOT NULL DEFAULT 0,
  inspected integer NOT NULL DEFAULT 0, wrote_since_inspection integer NOT NULL DEFAULT 0,
  writes_after_inspection integer NOT NULL DEFAULT 0, builds_after_inspection integer NOT NULL DEFAULT 0,
  loops integer NOT NULL DEFAULT 0, self_passes integer NOT NULL DEFAULT 0,
  final_project_revision integer, final_source_bytes integer NOT NULL DEFAULT 2
);
--> statement-breakpoint
CREATE VIEW session_summary_feed AS SELECT session_id, at, event, details FROM session_events WHERE 0;
--> statement-breakpoint
CREATE TRIGGER session_summary_feed_insert INSTEAD OF INSERT ON session_summary_feed BEGIN
  INSERT OR IGNORE INTO session_summaries (session_id) VALUES (NEW.session_id);
  UPDATE session_summaries SET
    first_at = COALESCE(first_at, NEW.at), last_at = NEW.at,
    terminal_at = CASE WHEN NEW.event IN ('complete', 'cancel') THEN NEW.at ELSE terminal_at END,
    terminal_event = CASE WHEN NEW.event IN ('complete', 'cancel') THEN NEW.event ELSE terminal_event END,
    event_count = event_count + 1,
    counts = json_patch(counts, json_object(NEW.event, COALESCE(json_extract(counts, '$."' || NEW.event || '"'), 0) + 1)),
    loops = loops + CASE WHEN NEW.event IN ('preview-frame', 'preview-playback') AND built = 1 THEN 1 ELSE 0 END,
    self_passes = self_passes + CASE WHEN NEW.event = 'build-success' AND wrote_since_inspection = 1 THEN 1 ELSE 0 END,
    writes_after_inspection = writes_after_inspection + CASE WHEN NEW.event = 'source-write' AND inspected = 1 THEN 1 ELSE 0 END,
    builds_after_inspection = builds_after_inspection + CASE WHEN NEW.event = 'build-success' AND wrote_since_inspection = 1 THEN 1 ELSE 0 END,
    wrote_since_inspection = CASE WHEN NEW.event = 'source-write' AND inspected = 1 THEN 1 WHEN NEW.event = 'build-success' AND wrote_since_inspection = 1 THEN 0 ELSE wrote_since_inspection END,
    wrote = CASE WHEN NEW.event = 'source-write' THEN 1 WHEN NEW.event IN ('preview-frame', 'preview-playback') AND built = 1 THEN 0 ELSE wrote END,
    built = CASE WHEN NEW.event = 'source-write' THEN 0 WHEN NEW.event = 'build-success' AND wrote = 1 THEN 1 WHEN NEW.event IN ('preview-frame', 'preview-playback') AND built = 1 THEN 0 ELSE built END,
    inspected = CASE WHEN NEW.event IN ('preview-frame', 'preview-playback') THEN 1 ELSE inspected END,
    final_project_revision = CASE WHEN NEW.event = 'complete' THEN json_extract(NEW.details, '$.projectRevision') ELSE final_project_revision END
  WHERE session_id = NEW.session_id;
END;
--> statement-breakpoint
INSERT INTO session_summary_feed SELECT session_id, at, event, details FROM session_events ORDER BY id;
--> statement-breakpoint
CREATE TRIGGER session_summary_event_insert AFTER INSERT ON session_events BEGIN
  INSERT INTO session_summary_feed (session_id, at, event, details) VALUES (NEW.session_id, NEW.at, NEW.event, NEW.details);
END;
--> statement-breakpoint
CREATE TRIGGER session_summary_source_insert AFTER INSERT ON source_snapshots BEGIN
  INSERT OR IGNORE INTO session_summaries (session_id) VALUES (NEW.session_id);
  UPDATE session_summaries SET final_source_bytes = length(CAST(NEW.files AS blob)) WHERE session_id = NEW.session_id;
END;
--> statement-breakpoint
INSERT OR IGNORE INTO session_summaries (session_id) SELECT id FROM composition_sessions;
--> statement-breakpoint
UPDATE session_summaries SET final_source_bytes = COALESCE((SELECT length(CAST(files AS blob)) FROM source_snapshots WHERE session_id = session_summaries.session_id ORDER BY revision DESC LIMIT 1), 2);
