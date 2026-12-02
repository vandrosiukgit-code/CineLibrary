BEGIN;

CREATE TABLE qbittorrent_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    protocol TEXT NOT NULL DEFAULT 'http',
    host TEXT NOT NULL DEFAULT '127.0.0.1',
    port INTEGER NOT NULL DEFAULT 8080,
    username TEXT NOT NULL DEFAULT 'admin',
    enabled INTEGER NOT NULL DEFAULT 0,
    interval_minutes INTEGER NOT NULL DEFAULT 10
);
INSERT INTO qbittorrent_settings (id) VALUES (1);

CREATE TABLE torrent_history (
    id INTEGER PRIMARY KEY,
    torrent_hash TEXT NOT NULL UNIQUE,
    client TEXT,
    source TEXT NOT NULL,
    name TEXT NOT NULL,
    size INTEGER,
    total_size INTEGER,
    added_on INTEGER,
    completion_on INTEGER,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    completed INTEGER,
    downloaded INTEGER,
    uploaded INTEGER,
    amount_left INTEGER,
    ratio REAL,
    availability REAL,
    progress REAL,
    state TEXT,
    save_path TEXT,
    category TEXT,
    tags TEXT,
    removed_from_client_at INTEGER
);
CREATE INDEX torrent_history_added ON torrent_history (added_on, id);
CREATE INDEX torrent_history_client ON torrent_history (client, removed_from_client_at);

CREATE TABLE torrent_files (
    id INTEGER PRIMARY KEY,
    torrent_hash TEXT NOT NULL REFERENCES torrent_history (torrent_hash),
    name TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    size INTEGER,
    progress REAL,
    UNIQUE (torrent_hash, relative_path)
);

CREATE TABLE qbittorrent_sync_status (
    client TEXT PRIMARY KEY,
    last_success_at INTEGER
);

CREATE TABLE torrent_download_observations (
    observed_at INTEGER NOT NULL,
    downloaded_bytes INTEGER NOT NULL
);
CREATE INDEX torrent_download_observed ON torrent_download_observations (observed_at);

INSERT INTO schema_migrations (version) VALUES (13);
COMMIT;
