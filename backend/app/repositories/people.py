from __future__ import annotations

import calendar
import json
import re
from contextlib import closing
from datetime import datetime, timezone
from typing import Any

from app.database import MovieDatabase
from app.repositories.movies import LOCAL_LIBRARY_OWNER_ID, MOVIE_AVAILABILITY_SQL


class PeopleRepository:
    def __init__(self, database: MovieDatabase) -> None:
        self.database = database

    def list_movie_targets(self) -> list[dict[str, int]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """SELECT m.id, m.tmdb_id FROM movies m
                   JOIN movie_user_data ud ON ud.movie_id = m.id
                   WHERE m.tmdb_id IS NOT NULL ORDER BY m.id"""
            ).fetchall()
            return [dict(row) for row in rows]

    def get_movie_target(self, movie_id: int) -> dict[str, int] | None:
        with self.database.connect() as connection:
            row = connection.execute(
                """SELECT m.id, m.tmdb_id FROM movies m
                   JOIN movie_user_data ud ON ud.movie_id = m.id
                   WHERE m.id = ? AND m.tmdb_id IS NOT NULL""",
                (movie_id,),
            ).fetchone()
            return dict(row) if row else None

    def find_by_tmdb_id(self, tmdb_id: int) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM people WHERE tmdb_id = ?", (tmdb_id,)
            ).fetchone()
            return dict(row) if row else None

    def list_due_people(self, now: datetime, *, excluded_ids: set[int], limit: int) -> list[dict[str, Any]]:
        exclude = ""
        if excluded_ids:
            placeholders = ", ".join("?" for _ in excluded_ids)
            exclude = f"AND id NOT IN ({placeholders})"
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""SELECT id, tmdb_id, last_refreshed_at FROM people
                    WHERE julianday(next_refresh_at) <= julianday(?) {exclude}
                    ORDER BY julianday(last_refreshed_at), id LIMIT ?""",
                (now.isoformat(), *excluded_ids, limit),
            ).fetchall()
            return [dict(row) for row in rows]

    def get_movie_credit(self, movie_id: int, credit_id: int) -> dict[str, Any] | None:
        with closing(self.database.connect()) as connection:
            row = connection.execute(
                """SELECT person_id, canonical_name, display_name, credit_type, tmdb_credit_id
                   FROM movie_credits WHERE movie_id = ? AND id = ?""",
                (movie_id, credit_id),
            ).fetchone()
            return dict(row) if row else None

    def attach_movie_credit(self, movie_id: int, credit_id: int, person_id: int, credit: dict[str, Any]) -> int | None:
        with closing(self.database.connect()) as connection, connection:
            connection.execute(
                """UPDATE movie_credits SET person_id = ?, tmdb_credit_id = COALESCE(?, tmdb_credit_id),
                   character = COALESCE(?, character), department = COALESCE(?, department),
                   job = COALESCE(?, job)
                   WHERE movie_id = ? AND id = ? AND person_id IS NULL""",
                (person_id, credit.get("credit_id"), credit.get("character"), credit.get("department"),
                 credit.get("job"), movie_id, credit_id),
            )
            row = connection.execute(
                "SELECT person_id FROM movie_credits WHERE movie_id = ? AND id = ?", (movie_id, credit_id),
            ).fetchone()
            return row["person_id"] if row else None

    @staticmethod
    def refresh_is_due(person: dict[str, Any], now: datetime | None = None) -> bool:
        current = now or datetime.now(timezone.utc)
        next_refresh = datetime.fromisoformat(person["next_refresh_at"]).replace(
            tzinfo=timezone.utc
        )
        return current >= next_refresh

    @staticmethod
    def _profile_values(bundle: dict[str, Any]) -> dict[str, Any]:
        translations = bundle.get("translations") or {}
        russian = next(
            (
                item.get("data") or {}
                for item in translations.get("translations", [])
                if item.get("iso_639_1") == "ru"
            ),
            {},
        )
        external_ids = bundle.get("external_ids") or {}
        name = bundle.get("name") or "Без имени"
        display_name = russian.get("name") or name
        biography = russian.get("biography") or bundle.get("biography") or ""
        profile_path = bundle.get("profile_path")
        return {
            "name": name,
            "display_name": display_name,
            "also_known_as": json.dumps(bundle.get("also_known_as") or [], ensure_ascii=False),
            "biography": biography,
            "birthday": bundle.get("birthday"),
            "deathday": bundle.get("deathday"),
            "place_of_birth": bundle.get("place_of_birth"),
            "gender": bundle.get("gender"),
            "known_for_department": bundle.get("known_for_department"),
            "profile_url": f"https://image.tmdb.org/t/p/h632{profile_path}" if profile_path else None,
            "homepage": bundle.get("homepage"),
            "imdb_id": external_ids.get("imdb_id") or bundle.get("imdb_id"),
            "wikidata_id": external_ids.get("wikidata_id"),
        }

    def upsert_person(self, bundle: dict[str, Any]) -> tuple[int, bool]:
        now = datetime.now(timezone.utc).replace(microsecond=0)
        next_refresh = self._add_months(now, 6)
        profile = self._profile_values(bundle)
        with self.database.connect() as connection:
            existing = connection.execute(
                "SELECT id FROM people WHERE tmdb_id = ?", (bundle["id"],)
            ).fetchone()
            connection.execute(
                """
                INSERT INTO people (
                    tmdb_id, name, display_name, also_known_as, biography,
                    birthday, deathday, place_of_birth, gender,
                    known_for_department, profile_url, homepage, imdb_id,
                    wikidata_id, last_refreshed_at, next_refresh_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(tmdb_id) DO UPDATE SET
                    name = excluded.name,
                    display_name = excluded.display_name,
                    also_known_as = excluded.also_known_as,
                    biography = excluded.biography,
                    birthday = excluded.birthday,
                    deathday = excluded.deathday,
                    place_of_birth = excluded.place_of_birth,
                    gender = excluded.gender,
                    known_for_department = excluded.known_for_department,
                    profile_url = excluded.profile_url,
                    homepage = excluded.homepage,
                    imdb_id = excluded.imdb_id,
                    wikidata_id = excluded.wikidata_id,
                    last_refreshed_at = excluded.last_refreshed_at,
                    next_refresh_at = excluded.next_refresh_at,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (
                    bundle["id"], profile["name"], profile["display_name"],
                    profile["also_known_as"], profile["biography"], profile["birthday"],
                    profile["deathday"], profile["place_of_birth"], profile["gender"],
                    profile["known_for_department"], profile["profile_url"], profile["homepage"],
                    profile["imdb_id"], profile["wikidata_id"],
                    now.isoformat(sep=" "),
                    next_refresh.isoformat(sep=" "),
                ),
            )
            person_id = connection.execute(
                "SELECT id FROM people WHERE tmdb_id = ?", (bundle["id"],)
            ).fetchone()["id"]
            return person_id, existing is None

    def save_refreshed_person(
        self, person: dict[str, Any], bundle: dict[str, Any], credits: list[dict[str, Any]],
    ) -> bool:
        profile = self._profile_values(bundle)
        for field, value in profile.items():
            if value is None or (field == "gender" and type(value) is int):
                continue
            if field == "gender" or not isinstance(value, str):
                raise ValueError(f"Invalid person profile field: {field}")
            if not value.strip():
                profile[field] = None
        if bundle.get("profile_path") and not str(bundle["profile_path"]).startswith("/"):
            raise ValueError("Invalid person profile image path")
        if profile["also_known_as"] == "[]":
            profile["also_known_as"] = None
        if profile["display_name"] == profile["name"]:
            profile["display_name"] = None
        now = datetime.now(timezone.utc).replace(microsecond=0)
        assignments = ", ".join(
            f"{field} = COALESCE(:{field}, {field})" for field in profile if field != "display_name"
        )
        with closing(self.database.connect()) as connection, connection:
            updated = connection.execute(
                f"""UPDATE people SET {assignments},
                    display_name = COALESCE(:display_name, CASE WHEN display_name = name THEN :name END, display_name),
                    last_refreshed_at = :now,
                    next_refresh_at = :next_refresh, updated_at = CURRENT_TIMESTAMP
                    WHERE id = :id AND tmdb_id = :tmdb_id AND last_refreshed_at = :previous_refresh""",
                {
                    **profile, "now": now.isoformat(sep=" "),
                    "next_refresh": self._add_months(now, 6).isoformat(sep=" "),
                    "id": person["id"], "tmdb_id": person["tmdb_id"],
                    "previous_refresh": person["last_refreshed_at"],
                },
            )
            if updated.rowcount != 1:
                return False
            existing = connection.execute(
                """SELECT credit_key, credit_kind, tmdb_movie_id, character, department, job
                   FROM person_filmography WHERE person_id = ? ORDER BY id""",
                (person["id"],),
            )
            keys = {}
            stored_keys = set()
            for credit in existing:
                keys.setdefault(self._credit_identity(credit), credit["credit_key"])
                stored_keys.add(credit["credit_key"])
            rows = []
            for credit in credits:
                identity = self._credit_identity(credit)
                external_id = credit["tmdb_credit_id"]
                stable_key = (
                    f"tmdb:movie:{credit['tmdb_movie_id']}:{credit['credit_kind']}:{external_id}"
                    if external_id else None
                )
                if stable_key not in stored_keys:
                    stable_key = keys.get(identity) or stable_key
                credit_key = stable_key or json.dumps(identity, ensure_ascii=False)
                keys[identity] = credit_key
                rows.append({**credit, "person_id": person["id"], "credit_key": credit_key})
            connection.executemany(
                """INSERT INTO person_filmography (
                    person_id, credit_key, credit_kind, tmdb_movie_id,
                    title, original_title, release_year, character, department, job,
                    poster_url, vote_average
                ) VALUES (
                    :person_id, :credit_key, :credit_kind, :tmdb_movie_id,
                    :title, :original_title, :release_year, :character, :department, :job,
                    :poster_url, :vote_average
                )
                ON CONFLICT(person_id, credit_key) DO UPDATE SET
                    title = COALESCE(:known_title, title),
                    original_title = COALESCE(:known_original_title, original_title),
                    release_year = COALESCE(excluded.release_year, release_year),
                    character = COALESCE(excluded.character, character),
                    department = COALESCE(excluded.department, department),
                    job = COALESCE(excluded.job, job),
                    poster_url = COALESCE(excluded.poster_url, poster_url),
                    vote_average = COALESCE(excluded.vote_average, vote_average)""",
                rows,
            )
        return True

    @staticmethod
    def _credit_identity(credit: Any) -> tuple[Any, ...]:
        return tuple(credit[field] if credit[field] is not None else "" for field in (
            "credit_kind", "tmdb_movie_id", "character", "department", "job",
        ))

    def link_movie_credit(
        self, movie_id: int, person_id: int, credit: dict[str, Any]
    ) -> None:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT id FROM movie_credits
                WHERE movie_id = ? AND credit_type = ?
                  AND (canonical_name = ? OR display_name = ?)
                ORDER BY id LIMIT 1
                """,
                (
                    movie_id,
                    credit["credit_type"],
                    credit["name"],
                    credit["name"],
                ),
            ).fetchone()
            values = (
                person_id,
                credit.get("credit_id"),
                credit.get("character"),
                credit.get("department"),
                credit.get("job"),
            )
            if row:
                connection.execute(
                    """
                    UPDATE movie_credits
                    SET person_id = ?, tmdb_credit_id = ?, character = ?,
                        department = ?, job = ?
                    WHERE id = ?
                    """,
                    (*values, row["id"]),
                )
            else:
                connection.execute(
                    """
                    INSERT INTO movie_credits (
                        movie_id, person_id, canonical_name, display_name,
                        credit_type, sort_order, tmdb_credit_id, character,
                        department, job
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        movie_id,
                        person_id,
                        credit["name"],
                        credit["name"],
                        credit["credit_type"],
                        credit["sort_order"],
                        credit.get("credit_id"),
                        credit.get("character"),
                        credit.get("department"),
                        credit.get("job"),
                    ),
                )

    def get_person(self, person_id: int) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            person = connection.execute(
                "SELECT * FROM people WHERE id = ?", (person_id,)
            ).fetchone()
        if person is None:
            return None
        result = dict(person)
        result["also_known_as"] = json.loads(result["also_known_as"])
        return result

    def get_legacy_filmography(self, person_id: int) -> list[dict[str, Any]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT 'movie' AS media_type, tmdb_movie_id, credit_kind,
                       title, original_title, release_year, character,
                       department, job, poster_url, vote_average
                FROM person_filmography
                WHERE person_id = ?
                ORDER BY release_year IS NULL, release_year DESC, title
                """,
                (person_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def match_filmography(
        self, tmdb_ids: set[int]
    ) -> dict[tuple[str, int], dict[str, Any]]:
        if not tmdb_ids:
            return {}
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT m.id, m.tmdb_id, ud.library_owner_id = ? AS in_library,
                       {MOVIE_AVAILABILITY_SQL} AS availability,
                       (SELECT json_group_array(source_url)
                        FROM movie_sources ms WHERE ms.movie_id = m.id) AS sources
                FROM movies m
                LEFT JOIN movie_user_data ud ON ud.movie_id = m.id
                WHERE m.tmdb_id IN (SELECT value FROM json_each(?))
                """,
                (LOCAL_LIBRARY_OWNER_ID, json.dumps(sorted(tmdb_ids))),
            ).fetchall()

        result = {}
        for row in rows:
            tmdb_id = row["tmdb_id"]
            match = next(
                (
                    source for url in json.loads(row["sources"])
                    if (source := re.match(
                        r"https?://(?:(?:www|api)\.)?themoviedb\.org/(?:3/)?(movie|tv)/(\d+)\b",
                        url,
                        flags=re.IGNORECASE,
                    )) and int(source[2]) == tmdb_id
                ),
                None,
            )
            # Older catalogue records do not have a typed TMDB source and used movie IDs.
            media_type = match[1].lower() if match else "movie"
            result[media_type, tmdb_id] = {
                "local_movie_id": row["id"],
                "in_library": bool(row["in_library"]),
                "availability": row["availability"],
            }
        return result

    @staticmethod
    def _add_months(value: datetime, months: int) -> datetime:
        month_index = value.month - 1 + months
        year = value.year + month_index // 12
        month = month_index % 12 + 1
        day = min(value.day, calendar.monthrange(year, month)[1])
        return value.replace(year=year, month=month, day=day)
