BEGIN IMMEDIATE;

ALTER TABLE recommendation_presets ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'
    CHECK (origin = 'user' OR (origin = 'ai' AND kind = 'technical' AND schema_version = 2));
ALTER TABLE recommendation_presets ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1);
ALTER TABLE recommendation_presets ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
ALTER TABLE recommendation_presets ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE recommendation_presets ADD COLUMN legacy_issues_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(legacy_issues_json));

UPDATE recommendation_presets
SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now');

CREATE TABLE recommendation_preset_legacy_archive (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    constraints_json TEXT NOT NULL CHECK (json_valid(constraints_json))
);

ALTER TABLE recommendation_presets ADD COLUMN legacy_source_id TEXT
    REFERENCES recommendation_preset_legacy_archive(id);

INSERT INTO schema_migrations(version) VALUES (23);
COMMIT;
