ALTER TABLE browser_operations ADD COLUMN authority text;
--> statement-breakpoint
ALTER TABLE browser_operations ADD COLUMN executor_id text;
--> statement-breakpoint
ALTER TABLE browser_operations ADD COLUMN attempt text;
--> statement-breakpoint
ALTER TABLE browser_operations ADD COLUMN lease_until integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE browser_operations ADD COLUMN attempts integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE browser_operations ADD COLUMN cleaned integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE INDEX idx_browser_operations_expiry ON browser_operations(cleaned, expires_at);
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN execution_revoked_at text;
--> statement-breakpoint
ALTER TABLE browser_operations ADD COLUMN active_uploads integer NOT NULL DEFAULT 0;
