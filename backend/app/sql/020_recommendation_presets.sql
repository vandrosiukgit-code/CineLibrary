BEGIN IMMEDIATE;

CREATE TABLE recommendation_presets (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES library_owners(id),
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    name_key TEXT NOT NULL,
    schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
    constraints_json TEXT NOT NULL CHECK (json_valid(constraints_json)),
    UNIQUE (owner_id, name_key)
);

INSERT INTO schema_migrations(version) VALUES (20);
COMMIT;
