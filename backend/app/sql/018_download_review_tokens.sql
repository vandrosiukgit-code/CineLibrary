BEGIN IMMEDIATE;

ALTER TABLE movie_download_attempts ADD COLUMN review_token TEXT NOT NULL DEFAULT '';
UPDATE movie_download_attempts SET review_token = lower(hex(randomblob(16)));

INSERT INTO schema_migrations(version) VALUES (18);
COMMIT;
