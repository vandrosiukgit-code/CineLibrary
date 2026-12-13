BEGIN IMMEDIATE;

ALTER TABLE api_credentials ADD COLUMN gemini_api_key TEXT NOT NULL DEFAULT '';

INSERT INTO schema_migrations(version) VALUES (22);
COMMIT;
