CREATE TABLE media_sync_inventory (
    root TEXT PRIMARY KEY,
    ready_paths TEXT NOT NULL
);

INSERT OR IGNORE INTO schema_migrations(version) VALUES (12);
