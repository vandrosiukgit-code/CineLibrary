BEGIN IMMEDIATE;

CREATE TABLE genres_with_tmdb (
    id INTEGER PRIMARY KEY,
    canonical_name TEXT NOT NULL,
    display_name TEXT NOT NULL,
    description TEXT,
    tmdb_id INTEGER CHECK (tmdb_id > 0)
);

CREATE TABLE movie_genres_with_tmdb (
    movie_id INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
    genre_id INTEGER NOT NULL REFERENCES genres_with_tmdb(id) ON DELETE RESTRICT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (movie_id, genre_id)
);

INSERT INTO genres_with_tmdb (id, canonical_name, display_name, description)
SELECT id, canonical_name, display_name, description FROM genres;

INSERT INTO movie_genres_with_tmdb (movie_id, genre_id, sort_order)
SELECT movie_id, genre_id, sort_order FROM movie_genres;

DROP TABLE movie_genres;
DROP TABLE genres;
ALTER TABLE genres_with_tmdb RENAME TO genres;
ALTER TABLE movie_genres_with_tmdb RENAME TO movie_genres;

CREATE UNIQUE INDEX idx_genres_tmdb_id ON genres(tmdb_id);
CREATE UNIQUE INDEX idx_genres_legacy_name ON genres(canonical_name) WHERE tmdb_id IS NULL;

INSERT INTO schema_migrations(version) VALUES (19);
COMMIT;
