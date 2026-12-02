BEGIN IMMEDIATE;

DROP TABLE IF EXISTS torrent_files;
DROP TABLE IF EXISTS torrent_history;
DROP TABLE IF EXISTS torrent_download_observations;
DROP TABLE IF EXISTS qbittorrent_sync_status;
DROP TABLE IF EXISTS qbittorrent_settings;

INSERT INTO schema_migrations (version) VALUES (14);
COMMIT;
