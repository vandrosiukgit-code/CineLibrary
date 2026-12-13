BEGIN IMMEDIATE;

ALTER TABLE recommendation_presets ADD COLUMN kind TEXT NOT NULL DEFAULT 'legacy'
    CHECK (kind IN ('legacy', 'emotional', 'technical'));

INSERT INTO schema_migrations(version) VALUES (21);
COMMIT;
