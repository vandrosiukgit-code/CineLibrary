from __future__ import annotations

import json
import re
import sqlite3
from typing import Any, Literal, NamedTuple

from app.database import MovieDatabase
from app.schemas.movie_research import MovieGenreDraft
from app.schemas.movies import MovieDraftImportRequest


LOCAL_LIBRARY_OWNER_ID = 1


class DownloadAttempt(NamedTuple):
    local_movie_id: int
    token: str


class DownloadAttemptConflict(RuntimeError):
    pass


def tmdb_source_types(movie: dict[str, Any]) -> set[str]:
    return {
        match[1].lower()
        for entry in movie.get("sources", [])
        if (match := re.match(
            r"https?://(?:(?:www|api)\.)?themoviedb\.org/(?:3/)?(movie|tv)/(\d+)\b",
            entry["source_url"], flags=re.IGNORECASE,
        )) and int(match[2]) == movie.get("tmdb_id")
    }


def confirmed_tmdb_identity(movie: dict[str, Any]) -> tuple[str, int] | None:
    tmdb_id = movie.get("tmdb_id")
    types = tmdb_source_types(movie)
    if isinstance(tmdb_id, int) and tmdb_id > 0 and len(types) == 1:
        return next(iter(types)), tmdb_id
    return None


WatchSource = Literal["baseline", "import", "manual"]


def record_preset_builder_watch(
    connection: sqlite3.Connection, owner_id: int, identity: tuple[str, int], source: WatchSource,
) -> None:
    connection.execute(
        """INSERT INTO preset_builder_watches (owner_id, media_type, tmdb_id, source) VALUES (?, ?, ?, ?)
           ON CONFLICT(owner_id, media_type, tmdb_id) DO NOTHING""",
        (owner_id, *identity, source),
    )


def _record_local_watch(connection: sqlite3.Connection, movie: dict[str, Any] | None, source: WatchSource) -> None:
    if movie and movie["in_library"] and (identity := confirmed_tmdb_identity(movie)):
        record_preset_builder_watch(connection, LOCAL_LIBRARY_OWNER_ID, identity, source)

MOVIE_AVAILABILITY_SQL = """(
    SELECT CASE
        WHEN SUM(mf.status = 'available') > 0 THEN 'available'
        WHEN SUM(mf.status = 'downloading') > 0 THEN 'downloading'
        WHEN SUM(mf.observation = 'interrupted') > 0 THEN 'interrupted'
        ELSE 'missing'
    END FROM movie_files mf WHERE mf.movie_id = m.id AND mf.observation IS NOT NULL
)"""


class MovieAlreadyExistsError(RuntimeError):
    pass


class UnknownTasteTagError(RuntimeError):
    pass


class MovieRepository:
    def __init__(self, database: MovieDatabase) -> None:
        self.database = database

    @staticmethod
    def _upsert_genre(connection: sqlite3.Connection, genre: MovieGenreDraft) -> int:
        canonical = " ".join(genre.canonical_name.split())
        display = " ".join(genre.display_name.split())
        if genre.tmdb_id is not None:
            return connection.execute(
                """
                INSERT INTO genres (canonical_name, display_name, tmdb_id) VALUES (?, ?, ?)
                ON CONFLICT(tmdb_id) DO UPDATE SET display_name = excluded.display_name
                RETURNING id
                """,
                (canonical, display, genre.tmdb_id),
            ).fetchone()["id"]

        for row in connection.execute("SELECT id, canonical_name FROM genres WHERE tmdb_id IS NULL ORDER BY id"):
            if " ".join(row["canonical_name"].split()).casefold() == canonical.casefold():
                connection.execute("UPDATE genres SET display_name = ? WHERE id = ?", (display, row["id"]))
                return row["id"]
        return connection.execute(
            "INSERT INTO genres (canonical_name, display_name) VALUES (?, ?) RETURNING id",
            (canonical, display),
        ).fetchone()["id"]

    def list_movies(
        self,
        *,
        search: str | None = None,
        watched: bool | None = None,
        personal_library: bool = False,
        include_media: bool = False,
        in_wishlist: bool | None = None,
        availability: str | None = None,
        genre: str | None = None,
        personal_rating_min: int | None = None,
        personal_rating_max: int | None = None,
        has_personal_rating: bool | None = None,
        has_taste_tags: bool | None = None,
        tag_code: str | None = None,
        sort: str = "release_desc",
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        parameters: list[Any] = []

        include_reserved = not personal_library and (include_media or availability in {"available", "downloading"})
        if personal_library:
            clauses.append("ud.library_owner_id = ?")
            parameters.append(LOCAL_LIBRARY_OWNER_ID)
        elif include_media:
            clauses.append(f"(ud.library_owner_id = ? OR {MOVIE_AVAILABILITY_SQL} IN ('available', 'downloading'))")
            parameters.append(LOCAL_LIBRARY_OWNER_ID)
        elif not include_reserved:
            clauses.append("ud.movie_id IS NOT NULL")
        if search:
            clauses.append(
                "(CASEFOLD(m.title) LIKE ? OR CASEFOLD(m.original_title) LIKE ? "
                "OR EXISTS ("
                "SELECT 1 FROM movie_credits mc WHERE mc.movie_id = m.id "
                "AND (CASEFOLD(mc.display_name) LIKE ? "
                "OR CASEFOLD(mc.canonical_name) LIKE ?)))"
            )
            pattern = f"%{search.casefold()}%"
            parameters.extend((pattern, pattern, pattern, pattern))
        if watched is not None:
            clauses.append("ud.watched = ?")
            parameters.append(int(watched))
        if in_wishlist is not None:
            clauses.append("ud.in_wishlist = ?")
            parameters.append(int(in_wishlist))
        if availability:
            clauses.append(f"{MOVIE_AVAILABILITY_SQL} = ?")
            parameters.append(availability)
        if genre:
            clauses.append(
                "EXISTS (SELECT 1 FROM movie_genres mg "
                "JOIN genres g ON g.id = mg.genre_id "
                "WHERE mg.movie_id = m.id "
                "AND (g.canonical_name = ? OR g.display_name = ?))"
            )
            parameters.extend((genre, genre))
        if personal_rating_min is not None:
            clauses.append("ud.personal_rating >= ?")
            parameters.append(personal_rating_min)
        if personal_rating_max is not None:
            clauses.append("ud.personal_rating <= ?")
            parameters.append(personal_rating_max)
        if has_personal_rating is not None:
            clauses.append(
                "ud.personal_rating IS NOT NULL"
                if has_personal_rating
                else "ud.personal_rating IS NULL"
            )
        if has_taste_tags is not None:
            tag_clause = (
                "EXISTS" if has_taste_tags else "NOT EXISTS"
            )
            clauses.append(
                f"{tag_clause} (SELECT 1 FROM movie_tags mt "
                "JOIN tags t ON t.id = mt.tag_id "
                "WHERE mt.movie_id = m.id AND t.code IS NOT NULL)"
            )
        if tag_code:
            clauses.append(
                "EXISTS (SELECT 1 FROM movie_tags mt "
                "JOIN tags t ON t.id = mt.tag_id "
                "WHERE mt.movie_id = m.id AND t.code = ?)"
            )
            parameters.append(tag_code)

        order_by = {
            "release_desc": "m.release_year DESC, m.title",
            "release_asc": "m.release_year ASC, m.title",
            "title_asc": "m.title COLLATE NOCASE ASC",
            "rating_desc": "ud.personal_rating IS NULL, ud.personal_rating DESC, m.title",
        }[sort]

        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        query = f"""
            SELECT m.id
            FROM movies m
            LEFT JOIN movie_user_data ud ON ud.movie_id = m.id
            {where}
            ORDER BY {order_by}
        """

        with self.database.connect() as connection:
            rows = connection.execute(query, parameters).fetchall()
            return [self._get_movie(connection, row["id"], include_reserved=include_reserved) for row in rows]

    def remove_from_library(self, movie_id: int) -> bool:
        with self.database.connect() as connection:
            removed = connection.execute(
                """UPDATE movie_user_data SET library_owner_id = NULL, watched = 0,
                   in_wishlist = 0, personal_rating = NULL, comment = '', updated_at = CURRENT_TIMESTAMP
                   WHERE movie_id = ? AND library_owner_id = ?""", (movie_id, LOCAL_LIBRARY_OWNER_ID),
            ).rowcount
            if removed:
                connection.execute("DELETE FROM movie_tags WHERE movie_id = ?", (movie_id,))
            return bool(removed)

    def get_movie(self, movie_id: int, *, include_reserved: bool = False) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            return self._get_movie(connection, movie_id, include_reserved=include_reserved)

    def list_genres(self, *, watched: bool | None = None, personal_library: bool = False) -> list[str]:
        clauses = []
        parameters = []
        if personal_library:
            clauses.append("ud.library_owner_id = ?")
            parameters.append(LOCAL_LIBRARY_OWNER_ID)
        if watched is not None:
            clauses.append("ud.watched = ?")
            parameters.append(int(watched))
        where = "WHERE " + " AND ".join(clauses) if clauses else ""
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT DISTINCT g.display_name
                FROM genres g
                JOIN movie_genres mg ON mg.genre_id = g.id
                JOIN movie_user_data ud ON ud.movie_id = mg.movie_id
                {where}
                ORDER BY g.display_name COLLATE NOCASE
                """,
                parameters,
            ).fetchall()
            return [row["display_name"] for row in rows]

    def find_by_tmdb_id(
        self, tmdb_id: int, *, include_reserved: bool = False
    ) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT id FROM movies WHERE tmdb_id = ?", (tmdb_id,)
            ).fetchone()
            return self._get_movie(
                connection, row["id"], include_reserved=include_reserved
            ) if row else None

    def reserve_download_movie(
        self, tmdb_id: int, title: str, original_title: str,
        release_year: int, poster_url: str | None,
    ) -> dict[str, Any]:
        # A reservation gets a CL but has no movie_user_data row until catalogue import.
        with self.database.connect() as connection:
            connection.execute(
                """
                INSERT INTO movies (tmdb_id, title, original_title, release_year, poster_url)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(tmdb_id) DO NOTHING
                """,
                (tmdb_id, title, original_title, release_year, poster_url),
            )
            movie_id = connection.execute(
                "SELECT id FROM movies WHERE tmdb_id = ?", (tmdb_id,)
            ).fetchone()["id"]
            return self._get_movie(connection, movie_id, include_reserved=True)

    def list_download_requests(self) -> list[dict[str, Any]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT id, tmdb_movie_id, local_movie_id, title,
                       international_title, file_name, telegram_message_id,
                       status, requested_at
                FROM movie_download_requests
                WHERE status = 'requested'
                ORDER BY requested_at DESC, id DESC
                """
            ).fetchall()
            return [dict(row) for row in rows]

    @staticmethod
    def _download_attempts(connection: sqlite3.Connection, tmdb_ids: list[int]) -> dict[int, DownloadAttempt]:
        if not tmdb_ids:
            return {}
        placeholders = ",".join("?" for _ in tmdb_ids)
        rows = connection.execute(
            f"SELECT tmdb_movie_id, local_movie_id, review_token FROM movie_download_attempts "
            f"WHERE tmdb_movie_id IN ({placeholders})",
            tmdb_ids,
        )
        return {row["tmdb_movie_id"]: DownloadAttempt(row["local_movie_id"], row["review_token"]) for row in rows}

    def get_download_attempts(self, tmdb_ids: list[int]) -> dict[int, DownloadAttempt]:
        with self.database.connect() as connection:
            return self._download_attempts(connection, tmdb_ids)

    def begin_download_attempts(
        self, movies: dict[int, int],
    ) -> tuple[dict[int, DownloadAttempt], dict[int, dict[str, Any]]]:
        if not movies:
            return {}, {}
        with self.database.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            pending = self._download_attempts(connection, list(movies))
            if pending:
                return pending, {}
            placeholders = ",".join("?" for _ in movies)
            active = {
                row["tmdb_movie_id"]: dict(row)
                for row in connection.execute(
                    f"""
                    SELECT r.id, r.tmdb_movie_id, r.local_movie_id, r.title, r.international_title,
                           r.file_name, r.telegram_message_id, r.status, r.requested_at
                    FROM movie_download_requests r
                    JOIN movies m ON m.tmdb_id = r.tmdb_movie_id
                    WHERE r.status = 'requested' AND r.tmdb_movie_id IN ({placeholders})
                      AND {MOVIE_AVAILABILITY_SQL} NOT IN ('downloading', 'interrupted')
                    """,
                    list(movies),
                )
            }
            connection.executemany(
                "INSERT INTO movie_download_attempts (tmdb_movie_id, local_movie_id, review_token) "
                "VALUES (?, ?, lower(hex(randomblob(16))))",
                ((tmdb_id, movie_id) for tmdb_id, movie_id in movies.items() if tmdb_id not in active),
            )
            return {}, active

    def renew_download_attempt(self, tmdb_id: int, token: str) -> None:
        with self.database.connect() as connection:
            changed = connection.execute(
                "UPDATE movie_download_attempts SET review_token = lower(hex(randomblob(16))) "
                "WHERE tmdb_movie_id = ? AND review_token = ?",
                (tmdb_id, token),
            ).rowcount
            if changed != 1:
                raise DownloadAttemptConflict("Попытка уже обработана или изменилась. Проверьте заявку заново.")

    def clear_download_attempts(self, tmdb_ids: list[int]) -> None:
        if tmdb_ids:
            with self.database.connect() as connection:
                connection.executemany(
                    "DELETE FROM movie_download_attempts WHERE tmdb_movie_id = ?",
                    [(tmdb_id,) for tmdb_id in tmdb_ids],
                )

    def create_download_request(
        self,
        *,
        tmdb_movie_id: int,
        local_movie_id: int | None,
        title: str,
        international_title: str | None = None,
        file_name: str | None = None,
        telegram_message_id: int | None = None,
        review_token: str | None = None,
    ) -> dict[str, Any]:
        with self.database.connect() as connection:
            if review_token is not None:
                deleted = connection.execute(
                    "DELETE FROM movie_download_attempts WHERE tmdb_movie_id = ? AND review_token = ?",
                    (tmdb_movie_id, review_token),
                ).rowcount
                if deleted != 1:
                    raise DownloadAttemptConflict("Попытка уже обработана или изменилась. Проверьте заявку заново.")
            connection.execute(
                """
                INSERT INTO movie_download_requests (
                    tmdb_movie_id, local_movie_id, title, international_title,
                    file_name, telegram_message_id, status
                ) VALUES (?, ?, ?, ?, ?, ?, 'requested')
                ON CONFLICT(tmdb_movie_id) DO UPDATE SET
                    local_movie_id = COALESCE(
                        excluded.local_movie_id,
                        movie_download_requests.local_movie_id
                    ),
                    title = excluded.title,
                    international_title = excluded.international_title,
                    file_name = excluded.file_name,
                    telegram_message_id = excluded.telegram_message_id,
                    status = 'requested',
                    requested_at = CURRENT_TIMESTAMP,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (
                    tmdb_movie_id,
                    local_movie_id,
                    title,
                    international_title,
                    file_name,
                    telegram_message_id,
                ),
            )
            row = connection.execute(
                """
                SELECT id, tmdb_movie_id, local_movie_id, title,
                       international_title, file_name, telegram_message_id,
                       status, requested_at
                FROM movie_download_requests
                WHERE tmdb_movie_id = ?
                """,
                (tmdb_movie_id,),
            ).fetchone()
            return dict(row)

    def mark_downloading(self, movie_id: int) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            exists = connection.execute(
                "SELECT 1 FROM movies WHERE id = ?", (movie_id,)
            ).fetchone()
            if exists is None:
                return None
            updated = connection.execute(
                """
                UPDATE movie_files
                SET status = 'downloading'
                WHERE movie_id = ? AND status != 'available' AND observation IS NULL
                """,
                (movie_id,),
            ).rowcount
            if updated == 0:
                has_available = connection.execute(
                    """
                    SELECT 1 FROM movie_files
                    WHERE movie_id = ? AND status = 'available'
                    """,
                    (movie_id,),
                ).fetchone()
                if has_available is None:
                    connection.execute(
                        "INSERT INTO movie_files (movie_id, status) VALUES (?, 'downloading')",
                        (movie_id,),
                    )
            return self._get_movie(connection, movie_id)

    def list_taste_tags(self) -> list[dict[str, Any]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT code, name AS label, category, sentiment, sort_order
                FROM tags
                WHERE code IS NOT NULL
                ORDER BY CASE category
                    WHEN 'viewing' THEN 1
                    WHEN 'emotion' THEN 2
                    WHEN 'strength' THEN 3
                    WHEN 'weakness' THEN 4
                    WHEN 'outcome' THEN 5
                    ELSE 6 END,
                    sort_order, id
                """
            ).fetchall()
            return [dict(row) for row in rows]

    def import_draft(self, payload: MovieDraftImportRequest, *, personal_library: bool = True) -> dict[str, Any]:
        movie = payload.movie
        with self.database.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            matches = connection.execute(
                """
                SELECT m.id, m.tmdb_id, m.imdb_id, ud.movie_id IS NULL AS reserved
                FROM movies m LEFT JOIN movie_user_data ud ON ud.movie_id = m.id
                WHERE m.tmdb_id = ? OR m.imdb_id = ?
                """,
                (movie.tmdb_id, movie.imdb_id),
            ).fetchall()
            if len(matches) > 1:
                raise MovieAlreadyExistsError("Movie already exists")
            duplicate = matches[0] if matches else None
            if duplicate and (not duplicate["reserved"] or duplicate["tmdb_id"] != movie.tmdb_id):
                if (personal_library and duplicate["tmdb_id"] == movie.tmdb_id
                        and (not duplicate["imdb_id"] or not movie.imdb_id or duplicate["imdb_id"] == movie.imdb_id)):
                    attached = connection.execute(
                        """UPDATE movie_user_data SET library_owner_id = ?, watched = ?,
                           personal_rating = COALESCE(?, personal_rating),
                           comment = CASE WHEN ? <> '' THEN ? ELSE comment END,
                           in_wishlist = ?, updated_at = CURRENT_TIMESTAMP
                           WHERE movie_id = ? AND library_owner_id IS NULL""",
                        (LOCAL_LIBRARY_OWNER_ID, int(payload.watched), payload.personal_rating,
                         payload.comment, payload.comment, int(payload.in_wishlist), duplicate["id"]),
                    )
                    if attached.rowcount:
                        stored = self._get_movie(connection, duplicate["id"])
                        if payload.watched:
                            _record_local_watch(connection, stored, "import")
                        return stored
                raise MovieAlreadyExistsError("Movie already exists")

            movie_id = connection.execute(
                """
                INSERT INTO movies (
                    title, original_title, release_year, tmdb_id, imdb_id,
                    runtime_minutes, original_language, overview, poster_url,
                    certification_country, certification_rating, imdb_rating,
                    tmdb_rating, is_new
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                ON CONFLICT(tmdb_id) DO UPDATE SET
                    title = excluded.title, original_title = excluded.original_title,
                    release_year = excluded.release_year, imdb_id = excluded.imdb_id,
                    runtime_minutes = excluded.runtime_minutes, original_language = excluded.original_language,
                    overview = excluded.overview, poster_url = excluded.poster_url,
                    certification_country = excluded.certification_country,
                    certification_rating = excluded.certification_rating, imdb_rating = excluded.imdb_rating,
                    tmdb_rating = excluded.tmdb_rating, is_new = excluded.is_new, updated_at = CURRENT_TIMESTAMP
                RETURNING id
                """,
                (
                    movie.title,
                    movie.original_title,
                    movie.release_year,
                    movie.tmdb_id,
                    movie.imdb_id,
                    movie.runtime_minutes,
                    movie.original_language,
                    movie.overview or "",
                    str(movie.poster_url) if movie.poster_url else None,
                    movie.certification.country if movie.certification else None,
                    movie.certification.rating if movie.certification else None,
                    movie.imdb_rating,
                    movie.tmdb_rating,
                ),
            ).fetchone()["id"]

            for sort_order, genre in enumerate(movie.genres):
                genre_id = self._upsert_genre(connection, genre)
                connection.execute(
                    """
                    INSERT INTO movie_genres (movie_id, genre_id, sort_order)
                    VALUES (?, ?, ?)
                    ON CONFLICT(movie_id, genre_id) DO NOTHING
                    """,
                    (movie_id, genre_id, sort_order),
                )

            for credit in movie.credits:
                connection.execute(
                    """
                    INSERT INTO movie_credits (
                        movie_id, person_id, canonical_name, display_name,
                        credit_type, sort_order
                    ) VALUES (?, NULL, ?, ?, ?, ?)
                    """,
                    (
                        movie_id,
                        credit.canonical_name,
                        credit.display_name,
                        credit.credit_type,
                        credit.sort_order,
                    ),
                )

            for sort_order, company in enumerate(movie.production_companies):
                connection.execute(
                    """
                    INSERT INTO movie_production_companies (
                        movie_id, company_name, sort_order
                    ) VALUES (?, ?, ?)
                    """,
                    (movie_id, company, sort_order),
                )

            for source in payload.sources:
                connection.execute(
                    """
                    INSERT INTO movie_sources (
                        movie_id, source_name, source_url, checked_at, notes
                    ) VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        movie_id,
                        source.source_name,
                        str(source.source_url),
                        source.checked_at.isoformat(),
                        ", ".join(source.supported_fields),
                    ),
                )

            connection.execute(
                """
                INSERT INTO movie_user_data (
                    movie_id, watched, personal_rating, comment, in_wishlist, library_owner_id
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    movie_id,
                    int(payload.watched),
                    payload.personal_rating,
                    payload.comment,
                    int(payload.in_wishlist),
                    LOCAL_LIBRARY_OWNER_ID if personal_library else None,
                ),
            )
            connection.execute(
                """
                INSERT INTO movie_files (movie_id, status)
                SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM movie_files WHERE movie_id = ?)
                """,
                (movie_id, payload.availability, movie_id),
            )
            stored = self._get_movie(connection, movie_id)
            if payload.watched and personal_library:
                _record_local_watch(connection, stored, "import")
            return stored

    def update_user_data(
        self, movie_id: int, changes: dict[str, Any], *, watch_source: WatchSource = "baseline",
    ) -> dict[str, Any] | None:
        column_map = {
            "watched": "watched",
            "personal_rating": "personal_rating",
            "comment": "comment",
            "in_wishlist": "in_wishlist",
        }
        assignments: list[str] = []
        parameters: list[Any] = []
        tag_codes = changes.get("tag_codes")
        if (changes.get("watched") is not None or changes.get("in_wishlist")
                or changes.get("personal_rating") is not None or (changes.get("comment") or "").strip()
                or tag_codes):
            assignments.append("library_owner_id = ?")
            parameters.append(LOCAL_LIBRARY_OWNER_ID)

        for field, value in changes.items():
            column = column_map.get(field)
            if column is None:
                continue
            assignments.append(f"{column} = ?")
            parameters.append(int(value) if isinstance(value, bool) else value)

        with self.database.connect() as connection:
            if changes.get("watched") is True:
                connection.execute(
                    f"""
                    INSERT INTO movie_user_data (movie_id)
                    SELECT m.id FROM movies m
                    WHERE m.id = ? AND {MOVIE_AVAILABILITY_SQL} = 'available'
                    ON CONFLICT(movie_id) DO NOTHING
                    """,
                    (movie_id,),
                )
            prior = connection.execute(
                "SELECT watched, library_owner_id FROM movie_user_data WHERE movie_id = ?", (movie_id,)
            ).fetchone()
            if prior is None:
                return None

            if assignments:
                assignments.append("updated_at = CURRENT_TIMESTAMP")
                parameters.append(movie_id)
                connection.execute(
                    f"UPDATE movie_user_data SET {', '.join(assignments)} "
                    "WHERE movie_id = ?",
                    parameters,
                )
            if tag_codes is not None:
                normalized_codes = list(dict.fromkeys(tag_codes))
                known_codes: set[str] = set()
                if normalized_codes:
                    placeholders = ", ".join("?" for _ in normalized_codes)
                    rows = connection.execute(
                        f"SELECT code FROM tags WHERE code IN ({placeholders})",
                        normalized_codes,
                    ).fetchall()
                    known_codes = {row["code"] for row in rows}
                unknown = set(normalized_codes) - known_codes
                if unknown:
                    raise UnknownTasteTagError(
                        f"Unknown taste tag codes: {', '.join(sorted(unknown))}"
                    )
                connection.execute(
                    """
                    DELETE FROM movie_tags
                    WHERE movie_id = ? AND tag_id IN (
                        SELECT id FROM tags WHERE code IS NOT NULL
                    )
                    """,
                    (movie_id,),
                )
                for code in normalized_codes:
                    connection.execute(
                        """
                        INSERT INTO movie_tags (movie_id, tag_id)
                        SELECT ?, id FROM tags WHERE code = ?
                        """,
                        (movie_id, code),
                    )
                connection.execute(
                    """
                    UPDATE movie_user_data
                    SET updated_at = CURRENT_TIMESTAMP
                    WHERE movie_id = ?
                    """,
                    (movie_id,),
                )
            stored = self._get_movie(connection, movie_id)
            if changes.get("watched") is True:
                previously_watched = prior["watched"] and prior["library_owner_id"] == LOCAL_LIBRARY_OWNER_ID
                _record_local_watch(connection, stored, "baseline" if previously_watched else watch_source)
            elif changes.get("watched") is False and prior["watched"] and prior["library_owner_id"] == LOCAL_LIBRARY_OWNER_ID:
                _record_local_watch(connection, stored, "baseline")
            return stored

    @staticmethod
    def preset_builder_library(connection: sqlite3.Connection, owner_id: int) -> list[dict[str, Any]]:
        rows = connection.execute(
            """SELECT m.tmdb_id, m.title, m.original_title, m.release_year, m.overview,
                      m.original_language, ud.personal_rating,
                      (SELECT json_group_array(source_url) FROM movie_sources WHERE movie_id = m.id) AS source_urls,
                      (SELECT json_group_array(canonical_name) FROM movie_credits
                       WHERE movie_id = m.id AND credit_type = 'director') AS directors,
                      (SELECT json_group_array(json_object('id', tmdb_id, 'name', canonical_name))
                       FROM movie_genres JOIN genres ON genre_id = genres.id WHERE movie_id = m.id) AS genres
               FROM movie_user_data ud JOIN movies m ON m.id = ud.movie_id
               WHERE ud.library_owner_id = ? AND ud.watched = 1 AND m.tmdb_id > 0
               ORDER BY m.tmdb_id""", (owner_id,),
        )
        works = []
        for row in rows:
            identity = confirmed_tmdb_identity({
                "tmdb_id": row["tmdb_id"], "sources": [{"source_url": url} for url in json.loads(row["source_urls"])],
            })
            if identity:
                media_type, tmdb_id = identity
                works.append({
                    "mediaType": media_type, "tmdbId": tmdb_id, "title": row["title"],
                    "originalTitle": row["original_title"], "year": row["release_year"],
                    "overview": row["overview"], "originalLanguage": row["original_language"],
                    "personalRating": row["personal_rating"], "genres": json.loads(row["genres"]),
                    "directors": json.loads(row["directors"]),
                })
        return works

    def _get_movie(
        self, connection: sqlite3.Connection, movie_id: int, *, include_reserved: bool = False
    ) -> dict[str, Any] | None:
        movie = connection.execute(
            f"""
            SELECT m.*, ud.watched, ud.personal_rating, COALESCE(ud.comment, '') AS comment,
                   ud.in_wishlist, ud.library_owner_id,
                   {MOVIE_AVAILABILITY_SQL} AS availability
            FROM movies m
            LEFT JOIN movie_user_data ud ON ud.movie_id = m.id
            WHERE m.id = ? AND (ud.movie_id IS NOT NULL OR ?)
            """,
            (movie_id, include_reserved),
        ).fetchone()
        if movie is None:
            return None

        genres = connection.execute(
            """
            SELECT g.id, g.canonical_name, g.display_name, g.tmdb_id
            FROM movie_genres mg
            JOIN genres g ON g.id = mg.genre_id
            WHERE mg.movie_id = ?
            ORDER BY mg.sort_order, g.id
            """,
            (movie_id,),
        ).fetchall()
        credits = connection.execute(
            """
            SELECT id, person_id, canonical_name, display_name, credit_type,
                   sort_order, character, department, job
            FROM movie_credits
            WHERE movie_id = ?
            ORDER BY credit_type, sort_order, id
            """,
            (movie_id,),
        ).fetchall()
        companies = connection.execute(
            """
            SELECT company_name FROM movie_production_companies
            WHERE movie_id = ? ORDER BY sort_order, id
            """,
            (movie_id,),
        ).fetchall()
        sources = connection.execute(
            """
            SELECT source_name, source_url, checked_at, notes
            FROM movie_sources WHERE movie_id = ? ORDER BY id
            """,
            (movie_id,),
        ).fetchall()
        tags = connection.execute(
            """
            SELECT t.name, t.code FROM movie_tags mt
            JOIN tags t ON t.id = mt.tag_id
            WHERE mt.movie_id = ?
            ORDER BY t.category, t.sort_order, t.id
            """,
            (movie_id,),
        ).fetchall()

        result = dict(movie)
        result["in_library"] = movie["library_owner_id"] == LOCAL_LIBRARY_OWNER_ID
        result["has_personal_marks"] = bool(
            movie["personal_rating"] is not None or movie["comment"].strip() or tags
        )
        result["genres"] = [dict(row) for row in genres]
        result["credits"] = [dict(row) for row in credits]
        result["production_companies"] = [row["company_name"] for row in companies]
        result["sources"] = [dict(row) for row in sources]
        result["user_data"] = {
            "watched": bool(movie["watched"]),
            "personal_rating": movie["personal_rating"],
            "comment": movie["comment"],
            "in_wishlist": bool(movie["in_wishlist"]),
            "tags": [row["name"] for row in tags],
            "tag_codes": [row["code"] for row in tags if row["code"]],
        }
        result["is_new"] = bool(movie["is_new"])
        return result
