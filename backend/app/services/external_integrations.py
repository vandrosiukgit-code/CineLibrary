"""Public settings metadata and the existing provider-specific API clients."""

from dataclasses import dataclass
from typing import Callable

from app.clients.gemini import GeminiClient
from app.clients.replicate import ReplicateClient
from app.clients.tmdb import TMDBClient


@dataclass(frozen=True)
class Integration:
    name: str
    description: str
    field_label: str
    documentation: str
    credentials_url: str
    capability: str
    column: str
    environment: str
    check: Callable[[str], bool]

    def public_settings(self, provider_id: str, configured: bool) -> dict:
        return {
            "id": provider_id, "name": self.name, "description": self.description,
            "documentationUrl": self.documentation, "credentialsUrl": self.credentials_url,
            "credentialFields": [{"id": "token", "label": self.field_label,
                                  "type": "password", "required": True}],
            "capabilities": [self.capability], "configured": configured,
        }


INTEGRATIONS = {
    "gemini": Integration(
        "Google Gemini", "Подбор кино, библиотекарь и Movie DNA", "API-ключ",
        "https://aistudio.google.com/docs/get-started",
        "https://aistudio.google.com/api-keys",
        "inference", "gemini_api_key", "GEMINI_API_KEY",
        lambda token: GeminiClient(token, timeout=10).check_access(),
    ),
    "replicate": Integration(
        "Replicate", "Доступ к моделям искусственного интеллекта", "API Token",
        "https://replicate.com/docs/reference/http",
        "https://replicate.com/docs/topics/security/api-tokens",
        "inference", "replicate_api_token", "REPLICATE_API_TOKEN",
        lambda token: ReplicateClient(token, timeout=10).check_access(),
    ),
    "tmdb": Integration(
        "TMDB", "Источник данных о фильмах, сериалах и людях", "Read Access Token",
        "https://developer.themoviedb.org/docs/getting-started",
        "https://developer.themoviedb.org/docs/authentication-application",
        "metadata", "tmdb_read_access_token", "TMDB_READ_ACCESS_TOKEN",
        lambda token: TMDBClient(token, timeout=10).check_access(),
    ),
}
