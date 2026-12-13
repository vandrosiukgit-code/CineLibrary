BEGIN IMMEDIATE;

CREATE TABLE preset_builder_watches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES library_owners(id),
    media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'tv')),
    tmdb_id INTEGER NOT NULL CHECK (tmdb_id > 0),
    source TEXT NOT NULL CHECK (source IN ('baseline', 'import', 'manual')),
    registered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (owner_id, media_type, tmdb_id)
);

CREATE INDEX preset_builder_manual_watches ON preset_builder_watches(owner_id, id) WHERE source = 'manual';

CREATE TABLE preset_builder_jobs (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES library_owners(id),
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
    watch_through INTEGER NOT NULL CHECK (watch_through >= 0),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    created_at INTEGER NOT NULL,
    available_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    lease_token TEXT,
    lease_until INTEGER,
    last_error TEXT,
    CHECK ((status = 'running' AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
        OR (status <> 'running' AND lease_token IS NULL AND lease_until IS NULL))
);

CREATE UNIQUE INDEX preset_builder_one_active_job ON preset_builder_jobs(owner_id)
WHERE status IN ('queued', 'running');
CREATE INDEX preset_builder_jobs_by_owner ON preset_builder_jobs(owner_id, created_at);

INSERT INTO schema_migrations(version) VALUES (24);
COMMIT;
