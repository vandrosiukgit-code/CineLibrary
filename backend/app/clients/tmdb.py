from __future__ import annotations

import json
import os
from collections.abc import Callable
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


class TMDBConfigurationError(RuntimeError):
    pass


class TMDBAPIError(RuntimeError):
    def __init__(self, message: str, *, status_code: int | None = None, user_message: str | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        if user_message is None:
            user_message = {
                401: "TMDB отклонил доступ. Проверьте ключ TMDB в настройках.",
                403: "TMDB отклонил доступ. Проверьте ключ TMDB в настройках.",
                404: "Фильм не найден в TMDB. Проверьте выбранный фильм.",
            }.get(status_code, "Не удалось получить данные из TMDB. Попробуйте ещё раз.")
        self.user_message = user_message


Transport = Callable[[str, dict[str, str], float], Any]


def _default_transport(
    url: str, headers: dict[str, str], timeout: float
) -> Any:
    request = Request(url, headers=headers, method="GET")
    try:
        with urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        raise TMDBAPIError(f"TMDB API returned HTTP {error.code}", status_code=error.code) from error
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

    def get_person_bundle(self, person_id: int) -> dict[str, Any]:
        return self._get(
            f"/person/{person_id}",
            {
                "language": "ru-RU",
                "append_to_response": "external_ids,movie_credits,translations",
            },
        )

    def _get(self, path: str, parameters: dict[str, Any]) -> Any:
        url = f"{self.base_url}{path}?{urlencode(parameters)}"
        return self.transport(
            url,
            {
                "Authorization": f"Bearer {self.read_access_token}",
                "Accept": "application/json",
            },
            self.timeout,
        )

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
