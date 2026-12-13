BEGIN IMMEDIATE;

ALTER TABLE recommendation_presets ADD COLUMN ai_active INTEGER NOT NULL DEFAULT 1 CHECK (ai_active IN (0, 1));
ALTER TABLE recommendation_presets ADD COLUMN generation_id TEXT REFERENCES preset_builder_jobs(id);
ALTER TABLE recommendation_presets ADD COLUMN ai_details_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(ai_details_json));

CREATE TABLE preset_builder_collection_history (
    generation_id TEXT PRIMARY KEY NOT NULL REFERENCES preset_builder_jobs(id),
    owner_id INTEGER NOT NULL REFERENCES library_owners(id),
    model_version TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    presets_json TEXT NOT NULL CHECK (json_valid(presets_json)),
    published_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO schema_migrations(version) VALUES (25);
COMMIT;
