ALTER TABLE `store_maintenance` ADD `reclamation_holders` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
DROP TRIGGER store_freeze;--> statement-breakpoint
CREATE TRIGGER store_freeze BEFORE UPDATE OF mutations_enabled ON store_maintenance
WHEN NEW.mutations_enabled = 0 AND OLD.mutations_enabled = 1 AND (
  OLD.reclamations_active > 0 OR json_type(OLD.reclamation_holders) <> 'object'
  OR EXISTS (SELECT 1 FROM json_each(OLD.reclamation_holders))
  OR EXISTS (SELECT 1 FROM asset_transfers WHERE active > 0)
  OR EXISTS (SELECT 1 FROM browser_operations WHERE active_uploads > 0 OR cleaned = -1)
  OR EXISTS (SELECT 1 FROM benchmark_deletions WHERE state <> 'complete'))
BEGIN SELECT RAISE(ABORT, 'Storage capture requires quiescent producers and reclamation'); END;
