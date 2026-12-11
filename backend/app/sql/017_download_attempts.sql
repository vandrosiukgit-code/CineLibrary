BEGIN IMMEDIATE;

CREATE TABLE IF NOT EXISTS movie_download_attempts (
    tmdb_movie_id INTEGER PRIMARY KEY,
    local_movie_id INTEGER NOT NULL
);

INSERT OR IGNORE INTO schema_migrations(version) VALUES (17);
COMMIT;
