BEGIN IMMEDIATE;

ALTER TABLE movie_files ADD COLUMN observation TEXT
    CHECK (observation IS NULL OR observation IN ('copy', 'interrupted'));

UPDATE movie_files SET observation = 'copy'
WHERE scan_root IS NOT NULL AND file_path IS NOT NULL
  AND status IN ('available', 'downloading')
  AND SCANNED_CL(file_path, file_format) = printf('CL-%06d', movie_id)
  AND (file_format IN ('dvd', 'bluray')
       OR (lower(substr(file_path, -4)) = '.!qb') = (status = 'downloading'));

CREATE UNIQUE INDEX idx_one_interruption_per_movie ON movie_files(movie_id)
    WHERE observation = 'interrupted';
INSERT INTO schema_migrations(version) VALUES (16);
COMMIT;
