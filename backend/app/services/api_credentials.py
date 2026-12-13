from __future__ import annotations

import os
from urllib.error import HTTPError
from typing import Any

from app.database import MovieDatabase
from app.clients.gemini import GeminiAPIError
from app.clients.replicate import ReplicateAPIError
from app.clients.tmdb import TMDBAPIError
from app.services.external_integrations import INTEGRATIONS, Integration


class APICredentialsError(RuntimeError):
    pass


class APICredentialsService:
    def __init__(self, database: MovieDatabase) -> None:
        self.database = database

    def apply_saved_credentials(self) -> None:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT gemini_api_key, replicate_api_token, tmdb_read_access_token
                FROM api_credentials WHERE id = 1
                """
            ).fetchone()
        if row is None:
            return
        for provider in INTEGRATIONS.values():
            if row[provider.column]:
                os.environ[provider.environment] = row[provider.column]

    def get_settings(self) -> dict[str, Any]:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT replicate_api_token, tmdb_read_access_token, updated_at
                FROM api_credentials WHERE id = 1
                """
            ).fetchone()
        return {
            "replicate_configured": bool(
                row and row["replicate_api_token"]
            ) or bool(os.getenv("REPLICATE_API_TOKEN")),
            "tmdb_configured": bool(
                row and row["tmdb_read_access_token"]
            ) or bool(os.getenv("TMDB_READ_ACCESS_TOKEN")),
            "updated_at": row["updated_at"] if row else None,
        }

    def _token(self, provider: Integration) -> str:
        with self.database.connect() as connection:
            row = connection.execute("SELECT * FROM api_credentials WHERE id = 1").fetchone()
        return (row and row[provider.column]) or os.getenv(provider.environment, "").strip()

    def integrations(self) -> list[dict]:
        return [provider.public_settings(key, bool(self._token(provider)))
                for key, provider in INTEGRATIONS.items() if key != "replicate"]

    def save_integration(self, provider: Integration, token: str) -> None:
        if not token:
            raise APICredentialsError("Введите новый ключ")
        with self.database.connect() as connection:
            connection.execute(
                "INSERT OR IGNORE INTO api_credentials "
                "(id, replicate_api_token, tmdb_read_access_token) VALUES (1, '', '')"
            )
            # The column comes exclusively from the server registry.
            connection.execute(
                f"UPDATE api_credentials SET {provider.column} = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1",
                (token,),
            )
        self.apply_saved_credentials()

    def check_integration(self, provider: Integration, draft: str) -> None:
        token = draft or self._token(provider)
        if not token:
            raise APICredentialsError("Введите ключ доступа")
        try:
            if not provider.check(token):
                raise APICredentialsError("Сервис не подтвердил авторизацию")
        except GeminiAPIError as error:
            if error.status_code in {400, 401, 403}:
                raise APICredentialsError("Gemini API отклонил ключ доступа") from None
            if error.status_code == 404:
                raise APICredentialsError("Выбранная модель Gemini недоступна для этого ключа") from None
            raise APICredentialsError("Gemini API недоступен. Попробуйте позже.") from None
        except (ReplicateAPIError, TMDBAPIError) as error:
            cause = error.__cause__
            if isinstance(cause, HTTPError) and cause.code in {401, 403}:
                raise APICredentialsError("Сервис отклонил ключ доступа") from None
            raise APICredentialsError("Сервис недоступен. Попробуйте позже.") from None

    def save(self, replicate_token: str | None, tmdb_token: str | None) -> dict[str, Any]:
        with self.database.connect() as connection:
            current = connection.execute(
                """
                SELECT replicate_api_token, tmdb_read_access_token
                FROM api_credentials WHERE id = 1
                """
            ).fetchone()
            replicate = (replicate_token or "").strip()
            tmdb = (tmdb_token or "").strip()
            if not replicate and current:
                replicate = current["replicate_api_token"]
            if not tmdb and current:
                tmdb = current["tmdb_read_access_token"]
            if not replicate:
                replicate = os.getenv("REPLICATE_API_TOKEN", "").strip()
            if not tmdb:
                tmdb = os.getenv("TMDB_READ_ACCESS_TOKEN", "").strip()
            if not replicate or not tmdb:
                raise APICredentialsError("Укажите оба API-токена")
            connection.execute(
                """
                INSERT INTO api_credentials (
                    id, replicate_api_token, tmdb_read_access_token
                ) VALUES (1, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    replicate_api_token = excluded.replicate_api_token,
                    tmdb_read_access_token = excluded.tmdb_read_access_token,
                    updated_at = CURRENT_TIMESTAMP
                """,
                (replicate, tmdb),
            )
        self.apply_saved_credentials()
        return self.get_settings()
