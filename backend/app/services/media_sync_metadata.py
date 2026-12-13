import sqlite3
from collections.abc import Callable
from contextlib import closing
from unicodedata import category, normalize

from app.clients.tmdb import TMDBAPIError, TMDBClient, TMDBConfigurationError
from app.repositories.movies import MovieRepository, tmdb_source_types
from app.schemas.movie_research import MovieCardDraft
from app.services.movie_card_builder import MovieCardBuilder, MovieCardBuilderError


MAX_METADATA_LOOKUPS = 10
MISSING_FIELDS_SQL = """
    SELECT m.*,
           trim(coalesce(m.overview, ''), char(9, 10, 11, 12, 13, 32, 160)) = '' AS no_overview,
           NOT EXISTS(SELECT 1 FROM movie_genres WHERE movie_id = m.id) AS no_genres,
           NOT EXISTS(SELECT 1 FROM movie_credits WHERE movie_id = m.id AND credit_type = 'director') AS no_director,
           NOT EXISTS(SELECT 1 FROM movie_credits WHERE movie_id = m.id AND credit_type = 'actor') AS no_actor
    FROM movies m
"""
MISSING_KEYS = ("no_overview", "no_genres", "no_director", "no_actor")


def _title_key(value: str) -> str:
    return "".join(char for char in normalize("NFKC", value).casefold()
                   if category(char)[0] not in {"P", "Z"})


def _matches(card: MovieCardDraft, row: sqlite3.Row) -> bool:
    return (card.tmdb_id == row["tmdb_id"]
            and card.release_year == row["release_year"]
            and _title_key(card.original_title) == _title_key(row["original_title"]))


def _fill_fields(
    movies: MovieRepository, movie_id: int, card: MovieCardDraft, checkpoint: Callable[[], None],
) -> tuple[bool, bool]:
    with closing(movies.database.connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        current = connection.execute(MISSING_FIELDS_SQL + " WHERE m.id = ?", (movie_id,)).fetchone()
        if current is None or not _matches(card, current):
            return False, True
        checkpoint()
        updated = False
        if current["no_overview"] and card.overview:
            connection.execute("UPDATE movies SET overview = ? WHERE id = ?", (card.overview, movie_id))
            updated = True
        confirmed_genres = [genre for genre in card.genres if genre.tmdb_id is not None]
        if current["no_genres"] and confirmed_genres:
            for index, genre in enumerate(confirmed_genres):
                match = connection.execute("SELECT id FROM genres WHERE tmdb_id = ?", (genre.tmdb_id,)).fetchone()
                genre_id = match[0] if match else movies._upsert_genre(connection, genre)
                connection.execute(
                    "INSERT OR IGNORE INTO movie_genres (movie_id, genre_id, sort_order) VALUES (?, ?, ?)",
                    (movie_id, genre_id, index),
                )
            updated = True
        new_credits = [credit for credit in card.credits
                       if credit.credit_type in {"director", "actor"} and current[f"no_{credit.credit_type}"]]
        if new_credits:
            connection.executemany(
                """INSERT INTO movie_credits (movie_id, canonical_name, display_name, credit_type, sort_order)
                   VALUES (?, ?, ?, ?, ?)""",
                ((movie_id, credit.canonical_name, credit.display_name, credit.credit_type, credit.sort_order)
                 for credit in new_credits),
            )
            updated = True
        after = connection.execute(MISSING_FIELDS_SQL + " WHERE m.id = ?", (movie_id,)).fetchone()
        checkpoint()
        return updated, any(after[key] for key in MISSING_KEYS)


def fill_sync_metadata(
    movies: MovieRepository, ready_ids: set[int], make_client: Callable[[], TMDBClient],
    report: Callable[[str], None], checkpoint: Callable[[], None],
) -> dict[str, int]:
    summary = dict.fromkeys(("updated", "incomplete", "failed", "deferred"), 0)
    if not ready_ids:
        return summary
    with closing(movies.database.connect()) as connection:
        candidates = []
        for row in connection.execute(MISSING_FIELDS_SQL + " WHERE m.tmdb_id > 0 ORDER BY m.id"):
            if row["id"] not in ready_ids or not any(row[key] for key in MISSING_KEYS):
                continue
            sources = connection.execute(
                "SELECT source_url FROM movie_sources WHERE movie_id = ?", (row["id"],),
            ).fetchall()
            if "tv" in tmdb_source_types({"tmdb_id": row["tmdb_id"], "sources": sources}):
                continue
            candidates.append(row)
    if not candidates:
        return summary
    checkpoint()
    try:
        client = make_client()
    except TMDBConfigurationError:
        report("Заполнение карточек пропущено. Проверьте настройки TMDB.")
        summary["deferred"] = len(candidates)
        return summary

    summary["deferred"] = max(0, len(candidates) - MAX_METADATA_LOOKUPS)
    report(f"Проверяем пропуски в карточках через TMDB. Фильмов за запуск — до {min(len(candidates), MAX_METADATA_LOOKUPS)}.")
    builder = MovieCardBuilder()
    for index, row in enumerate(candidates[:MAX_METADATA_LOOKUPS]):
        checkpoint()
        try:
            bundle = client.get_movie_bundle(row["tmdb_id"])
            checkpoint()
            card, _ = builder.build(bundle)
            if not _matches(card, row) or bundle["english"].get("id") != row["tmdb_id"]:
                raise MovieCardBuilderError("Данные не совпадают с карточкой")
        except TMDBAPIError as error:
            checkpoint()
            summary["failed"] += 1
            report(f"Не удалось получить данные TMDB для CL-{row['id']:06d}.")
            if error.status_code is None or error.status_code in {401, 403, 429} or error.status_code >= 500:
                summary["deferred"] = len(candidates) - index - 1
                break
            continue
        except (MovieCardBuilderError, KeyError, TypeError, AttributeError, ValueError):
            summary["failed"] += 1
            report(f"TMDB не подтвердил данные для CL-{row['id']:06d}.")
            continue
        updated, incomplete = _fill_fields(movies, row["id"], card, checkpoint)
        summary["updated"] += updated
        summary["incomplete"] += incomplete
    return summary
