BEGIN IMMEDIATE;

CREATE TABLE library_owners (
    id INTEGER PRIMARY KEY,
    display_name TEXT NOT NULL
);
INSERT INTO library_owners (id, display_name) VALUES (1, 'Наталия Михайловна');

ALTER TABLE movie_user_data ADD COLUMN library_owner_id INTEGER REFERENCES library_owners(id);
CREATE INDEX movie_user_data_owner ON movie_user_data(library_owner_id, movie_id);

-- Legacy imports also created empty personal rows for shared catalog entries.
UPDATE movie_user_data SET library_owner_id = 1
WHERE watched = 1 OR in_wishlist = 1 OR personal_rating IS NOT NULL
   OR length(trim(comment, char(9,10,11,12,13,32))) > 0
   OR EXISTS (SELECT 1 FROM movie_tags WHERE movie_tags.movie_id = movie_user_data.movie_id);

INSERT INTO schema_migrations(version) VALUES (15);
COMMIT;
