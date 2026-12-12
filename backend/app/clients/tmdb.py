from __future__ import annotations

import json
import os
from collections.abc import Callable
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from threading import Lock
from time import monotonic
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


class TMDBConfigurationError(RuntimeError):
    pass


class TMDBBackgroundBusy(RuntimeError):
    pass


class TMDBAPIError(RuntimeError):
    def __init__(
        self, message: str, *, status_code: int | None = None,
        user_message: str | None = None, retry_after: str | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.retry_after = retry_after
        if user_message is None:
            user_message = {
                401: "TMDB отклонил доступ. Проверьте ключ TMDB в настройках.",
                403: "TMDB отклонил доступ. Проверьте ключ TMDB в настройках.",
                404: "Фильм не найден в TMDB. Проверьте выбранный фильм.",
            }.get(status_code, "Не удалось получить данные из TMDB. Попробуйте ещё раз.")
        self.user_message = user_message


Transport = Callable[[str, dict[str, str], float], Any]

_request_lock = Lock()
_foreground_requests = 0
_background_request = False
_background_paused_until = 0.0


def retry_after_seconds(value: str | None) -> float | None:
    if value is None:
        return None
    value = value.strip()
    try:
        if value.isascii() and value.isdecimal():
            return float(int(value))
        until = parsedate_to_datetime(value)
        if until.tzinfo is None:
            until = until.replace(tzinfo=timezone.utc)
        return max(0.0, (until - datetime.now(timezone.utc)).total_seconds())
    except (ValueError, TypeError, OverflowError):
        return None


def _default_transport(
    url: str, headers: dict[str, str], timeout: float
) -> Any:
    request = Request(url, headers=headers, method="GET")
    try:
        with urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        raise TMDBAPIError(
            f"TMDB API returned HTTP {error.code}",
            status_code=error.code,
            retry_after=error.headers.get("Retry-After") if error.headers else None,
        ) from error
    except (URLError, TimeoutError, json.JSONDecodeError) as error:
        raise TMDBAPIError("TMDB API request failed") from error


class TMDBClient:
    def __init__(
        self,
        read_access_token: str,
        *,
        base_url: str = "https://api.themoviedb.org/3",
        timeout: float = 30,
        transport: Transport = _default_transport,
    ) -> None:
        if not read_access_token.strip():
            raise TMDBConfigurationError("TMDB_READ_ACCESS_TOKEN is not configured")
        self.read_access_token = read_access_token
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.transport = transport

    @classmethod
    def from_environment(cls) -> "TMDBClient":
        return cls(
            os.getenv("TMDB_READ_ACCESS_TOKEN", ""),
            base_url=os.getenv("TMDB_BASE_URL", "https://api.themoviedb.org/3"),
            timeout=float(os.getenv("TMDB_TIMEOUT_SECONDS", "30")),
        )

    def check_access(self) -> bool:
        return self._get("/authentication", {}).get("success") is True

    def search_movie(
        self, query: str, year: int | None = None, *, language: str = "ru-RU",
    ) -> list[dict[str, Any]]:
        return self._search_work("movie", query, year, language)

    def search_tv(
        self, query: str, year: int | None = None, *, language: str = "ru-RU",
    ) -> list[dict[str, Any]]:
        return self._search_work("tv", query, year, language)

    def _search_work(
        self, media_type: str, query: str, year: int | None, language: str,
    ) -> list[dict[str, Any]]:
        parameters: dict[str, Any] = {
            "query": query,
            "language": language,
            "include_adult": "false",
        }
        if year is not None:
            parameters["year" if media_type == "movie" else "first_air_date_year"] = year
        response = self._get(f"/search/{media_type}", parameters)
        return [self._candidate(item, media_type) for item in response.get("results", [])[:10]]

    def get_movie_candidate(self, tmdb_id: int, *, language: str = "ru-RU") -> dict[str, Any]:
        return self._candidate(self.get_movie_details(tmdb_id, language=language))

    def get_movie_details(self, tmdb_id: int, *, language: str = "ru-RU") -> dict[str, Any]:
        return self._get(f"/movie/{tmdb_id}", {"language": language})

    def get_movie_bundle(self, tmdb_id: int) -> dict[str, Any]:
        localized = self._get(
            f"/movie/{tmdb_id}",
            {
                "language": "ru-RU",
                "append_to_response": "credits,external_ids,release_dates,translations",
            },
        )
        english = self._get(f"/movie/{tmdb_id}", {"language": "en-US"})
        return {"localized": localized, "english": english}

    def get_movie_credits(self, tmdb_id: int) -> dict[str, Any]:
        return self._get(f"/movie/{tmdb_id}/credits", {"language": "ru-RU"})

    def get_person_profile(self, person_id: int) -> dict[str, Any]:
        return self._get(
            f"/person/{person_id}",
            {"language": "ru-RU", "append_to_response": "external_ids,translations"},
        )

    def get_person_filmography(self, person_id: int) -> dict[str, Any]:
        return self._get(
            f"/person/{person_id}/combined_credits", {"language": "ru-RU"}
        )

    def get_genres(self, media_type: str, *, language: str = "ru-RU") -> dict[str, Any]:
        return self._get(f"/genre/{media_type}/list", {"language": language})

    def get_countries(self) -> list[dict[str, Any]]:
        return self._get("/configuration/countries", {"language": "ru-RU"})

    def get_languages(self) -> list[dict[str, Any]]:
        return self._get("/configuration/languages", {})

    def get_certifications(self, media_type: str) -> dict[str, Any]:
        return self._get(f"/certification/{media_type}/list", {})

    def get_filmography_work(self, media_type: str, tmdb_id: int) -> dict[str, Any]:
        if media_type != "movie":
            return self._get(f"/{media_type}/{tmdb_id}", {"language": "ru-RU"})

        movie = self._get(
            f"/movie/{tmdb_id}", {"language": "ru-RU", "append_to_response": "translations"},
        )
        return {**movie, "overview": select_movie_overview(movie)}

    def get_tv_recommendation_details(self, tmdb_id: int) -> dict[str, Any]:
        return self._get(f"/tv/{tmdb_id}", {"language": "ru-RU", "append_to_response": "content_ratings"})

    def get_person_bundle(self, person_id: int, *, background: bool = False) -> dict[str, Any]:
        return self._get(
            f"/person/{person_id}",
            {
                "language": "ru-RU",
                "append_to_response": "external_ids,movie_credits,translations",
            },
            background=background,
        )

    def _get(self, path: str, parameters: dict[str, Any], *, background: bool = False) -> Any:
        global _foreground_requests, _background_request, _background_paused_until

        url = f"{self.base_url}{path}?{urlencode(parameters)}"
        with _request_lock:
            if background:
                if _foreground_requests or _background_request or monotonic() < _background_paused_until:
                    raise TMDBBackgroundBusy
                _background_request = True
            else:
                _foreground_requests += 1
        try:
            return self.transport(
                url,
                {
                    "Authorization": f"Bearer {self.read_access_token}",
                    "Accept": "application/json",
                },
                min(self.timeout, 10) if background else self.timeout,
            )
        except TMDBAPIError as error:
            if not background and error.status_code == 429:
                delay = retry_after_seconds(error.retry_after)
                with _request_lock:
                    _background_paused_until = max(
                        _background_paused_until, monotonic() + (60 if delay is None else delay),
                    )
            raise
        finally:
            with _request_lock:
                if background:
                    _background_request = False
                else:
                    _foreground_requests -= 1

    @staticmethod
    def _candidate(item: dict[str, Any], media_type: str = "movie") -> dict[str, Any]:
        is_movie = media_type == "movie"
        release_date = item.get("release_date" if is_movie else "first_air_date")
        year = release_date[:4] if isinstance(release_date, str) else ""
        return {
            "tmdbId": item.get("id"),
            "title": item.get("title" if is_movie else "name"),
            "originalTitle": item.get("original_title" if is_movie else "original_name"),
            "originalLanguage": item.get("original_language"),
            "releaseYear": int(year) if len(year) == 4 and year.isdecimal() else None,
            "overview": item.get("overview") or None,
        }


def select_movie_overview(localized: dict[str, Any], english_overview: Any = None) -> str | None:
    overview = localized.get("overview")
    if isinstance(overview, str) and overview.strip():
        return overview.strip()

    by_language = {}
    if isinstance(english_overview, str) and english_overview.strip():
        by_language["en"] = english_overview.strip()
    translations = (localized.get("translations") or {}).get("translations") or []
    for translation in translations:
        language = translation.get("iso_639_1")
        text = (translation.get("data") or {}).get("overview")
        if language and isinstance(text, str) and text.strip():
            by_language.setdefault(language, text.strip())

    preferred_languages = ("ru", "en", localized.get("original_language"))
    return next(
        (by_language[language] for language in preferred_languages if language in by_language),
        next(iter(by_language.values()), None),
    )
