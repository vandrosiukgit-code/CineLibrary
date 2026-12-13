from __future__ import annotations

import json
import os
from typing import Any

import httpx
from google import genai
from google.genai import errors, types


GEMINI_MODEL = "gemini-3.5-flash-lite"


class GeminiConfigurationError(RuntimeError):
    pass


class GeminiAPIError(RuntimeError):
    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class GeminiClient:
    def __init__(self, api_key: str, *, timeout: float = 180) -> None:
        self._api_key = api_key.strip()
        if not self._api_key:
            raise GeminiConfigurationError("GEMINI_API_KEY is not configured")
        self._http_options = types.HttpOptions(
            timeout=round(timeout * 1000),
            retry_options=types.HttpRetryOptions(attempts=1),
        )

    @classmethod
    def from_environment(cls) -> GeminiClient:
        return cls(
            os.getenv("GEMINI_API_KEY", ""),
            timeout=float(os.getenv("GEMINI_TIMEOUT_SECONDS", "180")),
        )

    def _client(self) -> genai.Client:
        return genai.Client(api_key=self._api_key, vertexai=False, http_options=self._http_options)

    def check_access(self) -> bool:
        try:
            with self._client() as client:
                return bool(client.models.get(model=GEMINI_MODEL).name)
        except errors.APIError as error:
            raise GeminiAPIError(f"Gemini API returned HTTP {error.code}", status_code=error.code) from None
        except httpx.RequestError:
            raise GeminiAPIError("Gemini API request failed") from None

    def generate_text(
        self, system_instruction: str, payload: dict[str, Any], *, max_output_tokens: int = 4096,
    ) -> str:
        try:
            with self._client() as client:
                response = client.models.generate_content(
                    model=GEMINI_MODEL,
                    contents=json.dumps(payload, ensure_ascii=False),
                    config=types.GenerateContentConfig(
                        system_instruction=system_instruction,
                        response_mime_type="application/json",
                        max_output_tokens=max_output_tokens,
                    ),
                )
        except errors.APIError as error:
            raise GeminiAPIError(f"Gemini API returned HTTP {error.code}", status_code=error.code) from None
        except httpx.TimeoutException:
            raise GeminiAPIError("Gemini API request timed out") from None
        except httpx.RequestError:
            raise GeminiAPIError("Gemini API request failed") from None
        text = response.text
        if not text or not text.strip():
            raise GeminiAPIError("Gemini returned an empty response")
        return text

    def generate_json(
        self, system_instruction: str, payload: dict[str, Any], *, max_output_tokens: int = 4096,
    ) -> Any:
        output = self.generate_text(system_instruction, payload, max_output_tokens=max_output_tokens)
        try:
            return json.loads(output)
        except json.JSONDecodeError:
            raise GeminiAPIError("Gemini returned invalid JSON") from None

    def next_action(
        self, system_instruction: str, movie_input: str, history: list[dict[str, Any]],
    ) -> dict[str, Any]:
        action = self.generate_json(
            system_instruction, {"movieInput": movie_input, "toolHistory": history}, max_output_tokens=2048,
        )
        if not isinstance(action, dict):
            raise GeminiAPIError("Gemini action must be a JSON object")
        return action
