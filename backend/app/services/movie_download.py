from __future__ import annotations

from app.clients.tmdb import TMDBAPIError, TMDBClient
from app.repositories.movies import MovieRepository
from app.services.telegram_delivery import (
    TelegramConfigurationError,
    TelegramDeliveryError,
    TelegramDeliveryService,
    build_movie_file_name,
)


class PartialMovieDownloadError(TelegramDeliveryError):
    def __init__(self, message: str, delivered_tmdb_ids: list[int]) -> None:
        super().__init__(message)
        self.delivered_tmdb_ids = delivered_tmdb_ids


class MovieDownloadService:
    def __init__(
        self,
        *,
        movies: MovieRepository,
        telegram: TelegramDeliveryService,
    ) -> None:
        self.movies = movies
        self.telegram = telegram

    def request_movies(self, tmdb_ids: list[int], *, prefer_posters: bool = False) -> list[dict]:
        if not self.telegram.get_settings()["configured"]:
            raise TelegramConfigurationError("Telegram-бот не настроен")
        unique_ids = list(dict.fromkeys(tmdb_ids))
        prepared = [self._prepare_movie(tmdb_id) for tmdb_id in unique_ids]
        messages = [(item["movie"], item["file_name"]) for item in prepared]
        results = {}
        try:
            for index, message_id in self.telegram.send_movie_requests(messages, prefer_posters=prefer_posters):
                item = prepared[index]
                movie = item["movie"]
                request = self.movies.create_download_request(
                    tmdb_movie_id=movie["tmdb_id"],
                    local_movie_id=movie["id"],
                    title=movie["title"],
                    international_title=item["international_title"],
                    file_name=item["file_name"],
                    telegram_message_id=message_id,
                )
                results[index] = {"movie": movie, "download_request": request}
        except TelegramDeliveryError as error:
            if results:
                raise PartialMovieDownloadError(
                    f"Telegram подтвердил доставку {len(results)} из {len(prepared)} фильмов. {error}",
                    [result["movie"]["tmdb_id"] for result in results.values()],
                ) from error
            raise
        return [results[index] for index in range(len(prepared))]

    def _prepare_movie(self, tmdb_id: int) -> dict:
        movie = self.movies.find_by_tmdb_id(tmdb_id, include_reserved=True)
        if movie is None:
            details = TMDBClient.from_environment().get_movie_details(tmdb_id)
            title = details.get("title")
            original_title = details.get("original_title")
            title = title.strip() if isinstance(title, str) else ""
            original_title = original_title.strip() if isinstance(original_title, str) else ""
            release_date = details.get("release_date")
            year = release_date[:4] if isinstance(release_date, str) else ""
            if (
                details.get("id") != tmdb_id or not (title or original_title)
                or not year.isdecimal() or not 1888 <= int(year) <= 2200
            ):
                raise TMDBAPIError("TMDB returned incomplete or mismatched movie identity")
            poster = details.get("poster_path")
            movie = self.movies.reserve_download_movie(
                tmdb_id, title or original_title, original_title or title, int(year),
                f"https://image.tmdb.org/t/p/w500{poster}" if isinstance(poster, str) and poster.startswith("/") else None,
            )
        international_title = movie["original_title"] or movie["title"]
        return {
            "movie": movie,
            "international_title": international_title,
            "file_name": build_movie_file_name(movie["id"], movie["title"], international_title, movie["release_year"]),
        }
