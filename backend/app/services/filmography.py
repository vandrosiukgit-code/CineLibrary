from __future__ import annotations

import json
from collections import OrderedDict
from collections.abc import Callable
from concurrent.futures import Future
from threading import Lock
from time import monotonic
from typing import Any

from app.clients.tmdb import TMDBAPIError, TMDBClient, TMDBConfigurationError
from app.repositories.people import PeopleRepository
from app.schemas.people import FilmographyMediaType


class FilmographyService:
    def __init__(
        self,
        repository: PeopleRepository,
        *,
        max_entries: int = 128,
        max_bytes: int = 16 * 1024 * 1024,
        ttl: float = 30 * 60,
    ) -> None:
        self.repository = repository
        self.max_entries = max_entries
        self.max_bytes = max_bytes
        self.ttl = ttl
        self._entries: OrderedDict[tuple[str, int], tuple[float, bytes]] = OrderedDict()
        self._pending: dict[tuple[str, int], Future[bytes]] = {}
        self._size = 0
        self._lock = Lock()

    def get_person(self, person_id: int) -> dict[str, Any] | None:
        person = self.repository.get_person(person_id)
        if person is None:
            return None
        tmdb_id = person["tmdb_id"]
        try:
            credits = self._load(("person", tmdb_id), lambda: self._fetch_credits(tmdb_id))
            unavailable = False
        except (TMDBAPIError, TMDBConfigurationError):
            credits = self.repository.get_legacy_filmography(person_id)
            unavailable = not credits

        matches = self.repository.match_filmography(
            {credit["tmdb_movie_id"] for credit in credits}
        )
        unmatched = {"local_movie_id": None, "in_library": False, "availability": None}
        person["filmography"] = [
            {**credit, **matches.get((credit["media_type"], credit["tmdb_movie_id"]), unmatched)}
            for credit in credits
        ]
        person["filmography_unavailable"] = unavailable
        return person

    def get_work(self, media_type: FilmographyMediaType, tmdb_id: int) -> dict[str, Any]:
        def fetch() -> dict[str, Any]:
            data = TMDBClient.from_environment().get_filmography_work(media_type, tmdb_id)
            work = self.project_work(data, media_type)
            if work is None or work["tmdb_movie_id"] != tmdb_id:
                raise TMDBAPIError("TMDB returned incomplete or mismatched work data")
            return work

        return self._load((media_type, tmdb_id), fetch)

    def get_genres(
        self, media_type: FilmographyMediaType, tmdb: TMDBClient | None = None, *, language: str = "ru-RU",
    ) -> list[dict[str, Any]]:
        def fetch() -> list[dict[str, Any]]:
            client = tmdb if tmdb is not None else TMDBClient.from_environment()
            response = client.get_genres(media_type) if language == "ru-RU" else client.get_genres(media_type, language=language)
            genres = response.get("genres")
            if not isinstance(genres, list) or not genres:
                raise TMDBAPIError("TMDB returned an incomplete genre dictionary")
            return genres

        return self._load((f"genres-{media_type}-{language}", 0), fetch)

    def get_constraint_options(self) -> dict[str, Any]:
        def fetch() -> dict[str, Any]:
            tmdb = TMDBClient.from_environment()
            countries = tmdb.get_countries()
            languages = tmdb.get_languages()
            if not isinstance(countries, list) or not isinstance(languages, list):
                raise TMDBAPIError("TMDB returned incomplete recommendation dictionaries")
            certifications_by_type = {}
            certifications: dict[str, list[str]] = {}
            for media_type in ("movie", "tv"):
                by_country = tmdb.get_certifications(media_type).get("certifications")
                if not isinstance(by_country, dict):
                    raise TMDBAPIError("TMDB returned incomplete certification dictionaries")
                certifications_by_type[media_type] = {
                    country: list(dict.fromkeys(item["certification"] for item in entries if item.get("certification")))
                    for country, entries in by_country.items()
                }
                for country, ratings in certifications_by_type[media_type].items():
                    certifications[country] = list(dict.fromkeys(certifications.get(country, []) + ratings))
            return {
                "countries": {
                    item["iso_3166_1"]: item.get("native_name") or item.get("english_name")
                    for item in countries if item.get("iso_3166_1")
                },
                "languages": {
                    item["iso_639_1"]: item.get("name") or item.get("english_name")
                    for item in languages if item.get("iso_639_1")
                },
                "certifications": certifications,
                "certificationsByType": certifications_by_type,
            }

        return self._load(("constraint-options", 0), fetch)

    def _load(
        self, key: tuple[str, int], fetch: Callable[[], Any]
    ) -> Any:
        with self._lock:
            now = monotonic()
            for expired in [key for key, (expires_at, _) in self._entries.items() if expires_at <= now]:
                self._size -= len(self._entries.pop(expired)[1])
            if key in self._entries:
                self._entries.move_to_end(key)
                return json.loads(self._entries[key][1])
            pending = self._pending.get(key)
            first_request = pending is None
            if pending is None:
                pending = self._pending[key] = Future()

        if not first_request:
            return json.loads(pending.result())

        try:
            result = fetch()
            payload = json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode()
            with self._lock:
                if self._pending.get(key) is pending and len(payload) <= self.max_bytes and self.max_entries > 0:
                    while self._entries and (
                        len(self._entries) >= self.max_entries
                        or self._size + len(payload) > self.max_bytes
                    ):
                        _, (_, evicted) = self._entries.popitem(last=False)
                        self._size -= len(evicted)
                    self._entries[key] = (monotonic() + self.ttl, payload)
                    self._size += len(payload)
            pending.set_result(payload)
            return result
        except Exception as error:
            pending.set_exception(error)
            raise
        finally:
            with self._lock:
                if self._pending.get(key) is pending:
                    del self._pending[key]

    def save_refreshed_person(self, person: dict[str, Any], bundle: dict[str, Any]) -> bool:
        if not isinstance(bundle, dict) or type(bundle.get("id")) is not int or bundle["id"] != person["tmdb_id"]:
            return False
        name = bundle.get("name")
        aliases = bundle.get("also_known_as")
        if not isinstance(name, str) or not name.strip() or (
            aliases is not None and (not isinstance(aliases, list) or any(not isinstance(alias, str) for alias in aliases))
        ):
            return False
        raw_credits = bundle.get("movie_credits")
        if not isinstance(raw_credits, dict):
            return False
        credits = []
        for kind in ("cast", "crew"):
            items = raw_credits.get(kind)
            if not isinstance(items, list):
                return False
            for item in items:
                if not isinstance(item, dict):
                    return False
                text_fields = (
                    "title", "original_title", "release_date", "poster_path", "credit_id", "character", "department", "job",
                )
                if any(item.get(field) is not None and not isinstance(item[field], str) for field in text_fields):
                    return False
                poster = item.get("poster_path")
                rating = item.get("vote_average")
                if (poster and not poster.startswith("/")) or (
                    rating is not None and (type(rating) not in (int, float) or not 0 <= rating <= 10)
                ):
                    return False
                work = self.project_work({**item, "genres": []}, "movie")
                if work is None:
                    return False
                credits.append({
                    **work, "credit_kind": kind, "known_title": item.get("title") or None,
                    "known_original_title": item.get("original_title") or None,
                    "tmdb_credit_id": item.get("credit_id"),
                    **{field: item.get(field) or None for field in ("character", "department", "job")},
                })
        try:
            if not self.repository.save_refreshed_person(person, bundle, credits):
                return False
        except (AttributeError, TypeError, ValueError):
            return False
        key = ("person", person["tmdb_id"])
        with self._lock:
            entry = self._entries.pop(key, None)
            if entry is not None:
                self._size -= len(entry[1])
            self._pending.pop(key, None)
        return True

    def _fetch_credits(self, tmdb_id: int) -> list[dict[str, Any]]:
        tmdb = TMDBClient.from_environment()
        data = tmdb.get_person_filmography(tmdb_id)
        credits = []
        seen = set()
        genres_by_type = {}
        for kind in ("cast", "crew"):
            for item in data.get(kind) or []:
                media_type = item.get("media_type")
                if media_type not in ("movie", "tv"):
                    continue
                work = self.project_work(item, media_type)
                if work is None:
                    continue
                credit = (item.get("character"), item.get("department"), item.get("job"))
                key = (kind, media_type, work["tmdb_movie_id"], *credit)
                if key in seen:
                    continue
                seen.add(key)
                genre_ids = item.get("genre_ids") or []
                if genre_ids and not work["genres"]:
                    if media_type not in genres_by_type:
                        try:
                            genres = self.get_genres(media_type, tmdb)
                        except TMDBAPIError:
                            genres = []
                        genres_by_type[media_type] = {
                            entry["id"]: entry["name"] for entry in genres
                        }
                    names = genres_by_type[media_type]
                    work["genre_details"] = [
                        {"tmdb_id": genre_id, "name": names[genre_id]} for genre_id in genre_ids if genre_id in names
                    ]
                    work["genres"] = [genre["name"] for genre in work["genre_details"]]
                documentary = (
                    99 in genre_ids
                    or any(genre.get("id") == 99 for genre in item.get("genres") or [])
                )
                credits.append({
                    **work, "credit_kind": kind, "character": credit[0],
                    "department": credit[1], "job": credit[2], "documentary": documentary,
                })
        return sorted(credits, key=lambda item: (-(item["release_year"] or 0), item["title"]))

    @staticmethod
    def project_work(item: dict[str, Any], media_type: FilmographyMediaType) -> dict[str, Any] | None:
        if media_type == "movie":
            title = item.get("title")
            original_title = item.get("original_title")
            date = item.get("release_date")
        else:
            title = item.get("name")
            original_title = item.get("original_name")
            date = item.get("first_air_date")
        tmdb_id = item.get("id")
        title = title or original_title
        if type(tmdb_id) is not int or tmdb_id <= 0 or not isinstance(title, str) or not title.strip():
            return None
        year = date[:4] if isinstance(date, str) else ""
        poster = item.get("poster_path")
        overview = item.get("overview")
        if media_type == "movie" and isinstance(overview, str):
            overview = overview.strip()
        genres = [
            {"name": genre["name"], "tmdb_id": genre["id"] if type(genre.get("id")) is int and genre["id"] > 0 else None}
            for genre in item.get("genres") or [] if genre.get("name")
        ]
        return {
            "media_type": media_type,
            "tmdb_movie_id": tmdb_id,
            "title": title,
            "original_title": original_title or title,
            "release_year": int(year) if len(year) == 4 and year.isdecimal() else None,
            "poster_url": f"https://image.tmdb.org/t/p/w185{poster}" if poster else None,
            "overview": overview or None,
            "genres": [genre["name"] for genre in genres],
            "genre_details": genres,
            "vote_average": None if item.get("vote_count") == 0 else item.get("vote_average"),
        }
