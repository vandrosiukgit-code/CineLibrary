from __future__ import annotations

import logging
import sqlite3
from threading import Lock

from app.clients.tmdb import TMDBAPIError, TMDBClient
from app.repositories.movies import DownloadAttempt, DownloadAttemptConflict, MovieRepository
from app.schemas.movies import DownloadReviewRequest
from app.services.telegram_delivery import (
    TelegramConfigurationError,
    TelegramDeliveryError,
    TelegramDeliveryRejectedError,
    TelegramDeliveryService,
    build_movie_file_name,
)


logger = logging.getLogger(__name__)


class MovieDownloadStorageError(RuntimeError):
    pass


class MovieDownloadReviewRequired(RuntimeError):
    def __init__(self, attempts: dict[int, DownloadAttempt]) -> None:
        items = [
            {"tmdbMovieId": tmdb_id, "cl": f"CL-{attempt.local_movie_id:06d}", "token": attempt.token}
            for tmdb_id, attempt in attempts.items()
        ]
        message = f"Проверьте Telegram: {', '.join(item['cl'] for item in items)}. Результат отправки неизвестен."
        super().__init__(message)
        self.detail = {"message": message, "reviewRequired": items}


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
        self._lock = Lock()
        self._pending_receipts: dict[int, int] = {}

    def request_movies(self, tmdb_ids: list[int], *, prefer_posters: bool = False) -> list[dict]:
        return self._request_locked(list(dict.fromkeys(tmdb_ids)), prefer_posters=prefer_posters)

    def review_attempt(self, tmdb_id: int, payload: DownloadReviewRequest) -> dict:
        return self._request_locked([tmdb_id], prefer_posters=payload.prefer_posters, review=payload)[0]

    def _request_locked(
        self, tmdb_ids: list[int], *, prefer_posters: bool, review: DownloadReviewRequest | None = None,
    ) -> list[dict]:
        with self._lock:
            try:
                if review is not None:
                    tmdb_id = tmdb_ids[0]
                    attempt = self.movies.get_download_attempts(tmdb_ids).get(tmdb_id)
                    if attempt is None or attempt.token != review.token:
                        raise DownloadAttemptConflict("Попытка уже обработана или изменилась. Проверьте заявку заново.")
                    movie = self.movies.find_by_tmdb_id(tmdb_id, include_reserved=True)
                    if movie is None or movie["id"] != attempt.local_movie_id:
                        raise DownloadAttemptConflict("Локальная карточка фильма изменилась. Проверьте заявку заново.")
                    if review.decision == "found" or tmdb_id in self._pending_receipts:
                        result = self._save_receipt(self._download_item(movie), review_token=review.token)
                        self._pending_receipts.pop(tmdb_id, None)
                        return [result]
                return self._request_movies(tmdb_ids, prefer_posters=prefer_posters, review=review)
            except sqlite3.Error as error:
                logger.warning(
                    "Download request SQLite error: %s", getattr(error, "sqlite_errorname", type(error).__name__),
                )
                if any(tmdb_id in self._pending_receipts for tmdb_id in tmdb_ids):
                    raise MovieDownloadStorageError(
                        "Telegram подтвердил доставку, но сохранить заявку не удалось. "
                        "Повторите заявку, чтобы восстановить запись."
                    ) from error
                raise MovieDownloadStorageError(
                    "База данных недоступна. Повторите заявку после восстановления доступа."
                ) from error

    def _request_movies(
        self, tmdb_ids: list[int], *, prefer_posters: bool, review: DownloadReviewRequest | None,
    ) -> list[dict]:
        new_ids = [tmdb_id for tmdb_id in tmdb_ids if tmdb_id not in self._pending_receipts]
        pending = self.movies.get_download_attempts(new_ids)
        if pending and review is None:
            raise MovieDownloadReviewRequired(pending)
        if new_ids and not self.telegram.get_settings()["configured"]:
            raise TelegramConfigurationError("Telegram-бот не настроен")
        prepared = [self._prepare_movie(tmdb_id) for tmdb_id in tmdb_ids]
        results = {
            index: self._save_receipt(item)
            for index, (tmdb_id, item) in enumerate(zip(tmdb_ids, prepared, strict=True))
            if tmdb_id in self._pending_receipts
        }
        unsent = [index for index in range(len(prepared)) if index not in results]
        delivery_error = None
        if unsent:
            if review is None:
                pending, active = self.movies.begin_download_attempts({
                    tmdb_ids[index]: prepared[index]["movie"]["id"] for index in unsent
                })
                if pending:
                    raise MovieDownloadReviewRequired(pending)
                for index in unsent:
                    request = active.get(tmdb_ids[index])
                    if request is not None:
                        results[index] = {"movie": prepared[index]["movie"], "download_request": request}
                unsent = [index for index in unsent if index not in results]
            else:
                self.movies.renew_download_attempt(tmdb_ids[0], review.token)
            if unsent:
                delivery_error = self._deliver(prepared, tmdb_ids, unsent, prefer_posters=prefer_posters)
            if isinstance(delivery_error, (TelegramDeliveryRejectedError, TelegramConfigurationError)):
                self.movies.clear_download_attempts([
                    tmdb_ids[index] for index in unsent if tmdb_ids[index] not in self._pending_receipts
                ])
            for index in unsent:
                if tmdb_ids[index] in self._pending_receipts:
                    results[index] = self._save_receipt(prepared[index])

        saved_ids = [tmdb_ids[index] for index in results if tmdb_ids[index] in self._pending_receipts]
        self.movies.clear_download_attempts(saved_ids)
        for tmdb_id in saved_ids:
            del self._pending_receipts[tmdb_id]
        if delivery_error is not None:
            if results and isinstance(delivery_error, TelegramDeliveryError):
                raise PartialMovieDownloadError(
                    f"Telegram подтвердил доставку {len(results)} из {len(prepared)} фильмов. {delivery_error}",
                    [tmdb_ids[index] for index in sorted(results)],
                ) from delivery_error
            raise delivery_error
        return [results[index] for index in range(len(prepared))]

    def _deliver(
        self, prepared: list[dict], tmdb_ids: list[int], unsent: list[int], *, prefer_posters: bool,
    ) -> TelegramDeliveryError | TelegramConfigurationError | None:
        messages = [(prepared[index]["movie"], prepared[index]["file_name"]) for index in unsent]
        try:
            for index, message_id in self.telegram.send_movie_requests(messages, prefer_posters=prefer_posters):
                self._pending_receipts[tmdb_ids[unsent[index]]] = message_id
        except (TelegramDeliveryError, TelegramConfigurationError) as error:
            return error
        return None

    def _save_receipt(self, item: dict, *, review_token: str | None = None) -> dict:
        movie = item["movie"]
        request = self.movies.create_download_request(
            tmdb_movie_id=movie["tmdb_id"],
            local_movie_id=movie["id"],
            title=movie["title"],
            international_title=item["international_title"],
            file_name=item["file_name"],
            telegram_message_id=self._pending_receipts.get(movie["tmdb_id"]),
            review_token=review_token,
        )
        return {"movie": movie, "download_request": request}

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
                raise TMDBAPIError(
                    "TMDB returned incomplete or mismatched movie identity",
                    user_message="TMDB вернул неполные данные фильма. Проверьте название и год выпуска.",
                )
            poster = details.get("poster_path")
            movie = self.movies.reserve_download_movie(
                tmdb_id, title or original_title, original_title or title, int(year),
                f"https://image.tmdb.org/t/p/w500{poster}" if isinstance(poster, str) and poster.startswith("/") else None,
            )
        return self._download_item(movie)

    @staticmethod
    def _download_item(movie: dict) -> dict:
        international_title = movie["original_title"] or movie["title"]
        return {
            "movie": movie,
            "international_title": international_title,
            "file_name": build_movie_file_name(movie["id"], movie["title"], international_title, movie["release_year"]),
        }
