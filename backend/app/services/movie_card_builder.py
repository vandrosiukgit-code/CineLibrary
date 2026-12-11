from __future__ import annotations

import logging
import re
from datetime import date
from typing import Any

from pydantic import ValidationError

from app.clients.tmdb import select_movie_overview
from app.schemas.movie_research import (
    IMDB_ID_PATTERN,
    CertificationDraft,
    MovieCardDraft,
    MovieCreditDraft,
    MovieGenreDraft,
    MovieSourceDraft,
)


logger = logging.getLogger(__name__)


class MovieCardBuilderError(RuntimeError):
    pass


def _optional_text(value: Any) -> str | None:
    return (value.strip() or None) if isinstance(value, str) else None


class MovieCardBuilder:
    WRITER_JOBS = {"Screenplay", "Writer", "Story"}
    COMPOSER_JOBS = {"Original Music Composer", "Music"}

    def build(
        self, bundle: dict[str, Any]
    ) -> tuple[MovieCardDraft, list[MovieSourceDraft]]:
        localized = bundle["localized"]
        english = bundle["english"]
        release_date = localized.get("release_date") or english.get("release_date") or ""
        try:
            tmdb_id = int(localized.get("id") or 0)
        except (TypeError, ValueError, OverflowError):
            tmdb_id = 0
        if tmdb_id <= 0:
            logger.warning("Movie identity validation failed: tmdbId")
            raise MovieCardBuilderError("TMDB не вернул корректный идентификатор фильма.")
        year = release_date[:4] if isinstance(release_date, str) else ""
        if len(year) != 4 or not year.isdecimal():
            logger.warning("Movie identity validation failed: tmdb_id=%s field=releaseYear", tmdb_id)
            raise MovieCardBuilderError("TMDB не вернул год выпуска. Проверьте выбранный фильм.")

        runtimes = (localized.get("runtime"), english.get("runtime"))
        runtime_minutes = next(
            (runtime for runtime in runtimes if type(runtime) is int and runtime > 0),
            None,
        )
        try:
            imdb_id = _optional_text((localized.get("external_ids") or {}).get("imdb_id"))
            card = MovieCardDraft(
                title=(
                    localized.get("title")
                    or localized.get("original_title")
                    or english.get("title")
                ),
                originalTitle=(
                    localized.get("original_title") or english.get("original_title")
                ),
                releaseYear=int(year),
                tmdbId=tmdb_id,
                imdbId=imdb_id if imdb_id and re.fullmatch(IMDB_ID_PATTERN, imdb_id) else None,
                runtimeMinutes=runtime_minutes,
                countries=[
                    country["name"]
                    for country in (english.get("production_countries") or [])
                    if country.get("name")
                ],
                originalLanguage=_optional_text(localized.get("original_language")),
                certification=self._certification(localized.get("release_dates") or {}),
                genres=self._genres(localized, english),
                overview=select_movie_overview(localized, english.get("overview")),
                credits=self._credits(localized.get("credits") or {}),
                productionCompanies=[
                    company["name"]
                    for company in (localized.get("production_companies") or [])
                    if company.get("name")
                ],
                tmdbRating=self._rating(localized),
                imdbRating=None,
                posterUrl=(
                    self._poster_url(localized.get("poster_path"))
                    or self._poster_url(english.get("poster_path"))
                ),
            )
        except ValidationError as error:
            fields = [issue["loc"] for issue in error.errors(include_input=False, include_context=False)]
            logger.warning("TMDB movie card validation failed: tmdb_id=%s fields=%s", tmdb_id, fields)
            raise MovieCardBuilderError("Данные фильма из TMDB не прошли проверку. Проверьте выбранный фильм.") from error
        except (KeyError, TypeError, ValueError) as error:
            logger.warning("TMDB movie card has invalid data: tmdb_id=%s type=%s", tmdb_id, type(error).__name__)
            raise MovieCardBuilderError("TMDB вернул данные фильма в неверном формате.") from error

        source = MovieSourceDraft(
            sourceName="TMDB",
            sourceUrl=f"https://www.themoviedb.org/movie/{tmdb_id}",
            checkedAt=date.today(),
            supportedFields=[
                "title",
                "originalTitle",
                "releaseYear",
                "tmdbId",
                "imdbId",
                "runtimeMinutes",
                "countries",
                "originalLanguage",
                "certification",
                "genres",
                "overview",
                "credits",
                "productionCompanies",
                "tmdbRating",
                "posterUrl",
            ],
        )
        return card, [source]

    @staticmethod
    def _genres(
        localized: dict[str, Any], english: dict[str, Any]
    ) -> list[MovieGenreDraft]:
        english_by_id = {
            genre["id"]: genre["name"]
            for genre in (english.get("genres") or [])
            if genre.get("id") and genre.get("name")
        }
        return [
            MovieGenreDraft(
                canonicalName=english_by_id.get(genre.get("id"), genre["name"]),
                displayName=genre["name"],
                tmdbId=genre["id"] if type(genre.get("id")) is int and genre["id"] > 0 else None,
            )
            for genre in (localized.get("genres") or [])
            if genre.get("name")
        ]

    def _credits(self, credits: dict[str, Any]) -> list[MovieCreditDraft]:
        result: list[MovieCreditDraft] = []
        seen: set[tuple[str, str]] = set()

        actors = sorted(credits.get("cast") or [], key=lambda item: item.get("order", 9999))
        for order, person in enumerate(actors[:10]):
            self._append_credit(result, seen, person, "actor", order)

        role_jobs = {
            "director": {"Director"},
            "producer": {"Producer"},
            "writer": self.WRITER_JOBS,
            "composer": self.COMPOSER_JOBS,
        }
        crew = credits.get("crew") or []
        for role, jobs in role_jobs.items():
            role_order = 0
            for person in crew:
                if person.get("job") not in jobs:
                    continue
                if self._append_credit(result, seen, person, role, role_order):
                    role_order += 1
        return result

    @staticmethod
    def _append_credit(
        result: list[MovieCreditDraft],
        seen: set[tuple[str, str]],
        person: dict[str, Any],
        role: str,
        order: int,
    ) -> bool:
        name = person.get("name") or person.get("original_name")
        if not name:
            return False
        key = (name.casefold(), role)
        if key in seen:
            return False
        seen.add(key)
        result.append(
            MovieCreditDraft(
                canonicalName=name,
                displayName=name,
                creditType=role,
                sortOrder=order,
                personId=None,
            )
        )
        return True

    @staticmethod
    def _certification(release_dates: dict[str, Any]) -> CertificationDraft | None:
        by_country = {
            item.get("iso_3166_1"): item.get("release_dates") or []
            for item in (release_dates.get("results") or [])
        }
        for country in ("UA", "US"):
            for release in by_country.get(country, []):
                rating = _optional_text(release.get("certification"))
                if rating:
                    return CertificationDraft(country=country, rating=rating)
        return None

    @staticmethod
    def _rating(movie: dict[str, Any]) -> float | None:
        if movie.get("vote_count") == 0:
            return None
        value = movie.get("vote_average")
        if value is None or isinstance(value, bool):
            return None
        try:
            rating = float(value)
        except (TypeError, ValueError, OverflowError):
            return None
        return rating if 0 <= rating <= 10 else None

    @staticmethod
    def _poster_url(path: str | None) -> str | None:
        path = _optional_text(path)
        return f"https://image.tmdb.org/t/p/w500{path}" if path and path.startswith("/") else None
