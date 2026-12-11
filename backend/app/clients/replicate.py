from __future__ import annotations

import json
import logging
import os
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

logger = logging.getLogger(__name__)
NANO_MODEL = "openai/gpt-5-nano"
MINI_MODEL = "openai/gpt-5-mini"


class ReplicateConfigurationError(RuntimeError):
    pass


class ReplicateAPIError(RuntimeError):
    pass


class ReplicateClient:
    def __init__(
        self,
        api_token: str,
        *,
        model: str = NANO_MODEL,
        base_url: str = "https://api.replicate.com/v1",
        timeout: float = 180,
    ) -> None:
        if not api_token.strip():
            raise ReplicateConfigurationError("REPLICATE_API_TOKEN is not configured")
        self.api_token = api_token
        self.model = model.strip("/")
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    @classmethod
    def from_environment(cls, *, model: str) -> "ReplicateClient":
        return cls(
            os.getenv("REPLICATE_API_TOKEN", ""),
            model=model,
            base_url=os.getenv("REPLICATE_BASE_URL", "https://api.replicate.com/v1"),
            timeout=float(os.getenv("REPLICATE_TIMEOUT_SECONDS", "180")),
        )

    def next_action(
        self,
        system_instruction: str,
        movie_input: str,
        history: list[dict[str, Any]],
    ) -> dict[str, Any]:
        output = self.generate_text(
            system_instruction,
            {"movieInput": movie_input, "toolHistory": history},
            max_output_tokens=2048,
        )
        action = self._parse_json(output)
        if not isinstance(action, dict):
            raise ReplicateAPIError("Model action must be a JSON object")
        return action

    def check_access(self) -> bool:
        return bool(self._request("GET", f"{self.base_url}/account").get("username"))

    def generate_json(
        self,
        system_instruction: str,
        payload: dict[str, Any],
        *,
        max_output_tokens: int = 4096,
    ) -> Any:
        output = self.generate_text(
            system_instruction, payload,
            max_output_tokens=max_output_tokens,
        )
        return self._parse_json(output)

    def generate_text(
        self,
        system_instruction: str,
        payload: dict[str, Any],
        *,
        max_output_tokens: int = 4096,
    ) -> str:
        return self._run(
            {
                "prompt": json.dumps(payload, ensure_ascii=False),
                "system_prompt": system_instruction,
                "reasoning_effort": "minimal",
                "max_completion_tokens": max_output_tokens,
            }
        )

    def _run(self, model_input: dict[str, Any]) -> str:
        started = time.monotonic()
        try:
            output = self._predict(model_input, started + self.timeout)
            text = self._output_text(output)
        except ReplicateAPIError as error:
            logger.warning(
                "Replicate model=%s elapsed=%.2fs: %s",
                self.model, time.monotonic() - started, error,
            )
            raise
        logger.info(
            "Replicate model=%s status=succeeded elapsed=%.2fs",
            self.model, time.monotonic() - started,
        )
        return text

    def _predict(self, model_input: dict[str, Any], deadline: float) -> Any:
        prediction = self._request(
            "POST",
            f"{self.base_url}/models/{self.model}/predictions",
            payload={"input": model_input},
            prefer_wait=True,
            deadline=deadline,
        )
        while prediction.get("status") in ("starting", "processing"):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ReplicateAPIError("Replicate prediction timed out")
            urls = prediction.get("urls")
            get_url = urls.get("get") if isinstance(urls, dict) else None
            if not isinstance(get_url, str) or not get_url:
                raise ReplicateAPIError("Replicate returned no prediction status URL")
            time.sleep(min(0.5, remaining))
            prediction = self._request("GET", get_url, deadline=deadline)

        status = prediction.get("status")
        if status in ("failed", "canceled", "aborted"):
            raise ReplicateAPIError(f"Replicate prediction ended with status {status}")
        if status != "succeeded":
            raise ReplicateAPIError("Replicate returned an unexpected prediction status")
        return prediction.get("output")

    @staticmethod
    def _output_text(output: Any) -> str:
        if isinstance(output, list) and all(isinstance(item, str) for item in output):
            text = "".join(output)
        elif isinstance(output, str):
            text = output
        else:
            raise ReplicateAPIError("Replicate returned an unexpected model output")
        if not text.strip():
            raise ReplicateAPIError("Replicate returned an empty model output")
        return text

    def _request(
        self,
        method: str,
        url: str,
        *,
        payload: dict[str, Any] | None = None,
        prefer_wait: bool = False,
        deadline: float | None = None,
    ) -> dict[str, Any]:
        headers = {
            "Authorization": f"Bearer {self.api_token}",
            "Accept": "application/json",
        }
        if prefer_wait:
            headers["Prefer"] = "wait"
        data = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = Request(url, data=data, headers=headers, method=method)
        timeout = self.timeout if deadline is None else deadline - time.monotonic()
        if timeout <= 0:
            raise ReplicateAPIError("Replicate prediction timed out")
        try:
            with urlopen(request, timeout=timeout) as response:
                result = json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            reason = " (model or resource is no longer available)" if error.code == 410 else ""
            raise ReplicateAPIError(
                f"Replicate API returned HTTP {error.code}{reason}"
            ) from error
        except TimeoutError as error:
            raise ReplicateAPIError("Replicate API request timed out") from error
        except (URLError, UnicodeDecodeError, json.JSONDecodeError) as error:
            raise ReplicateAPIError("Replicate API request failed") from error
        if deadline is not None and time.monotonic() >= deadline:
            raise ReplicateAPIError("Replicate prediction timed out")
        if not isinstance(result, dict):
            raise ReplicateAPIError("Replicate returned an unexpected API response")
        return result

    @staticmethod
    def _parse_json(output: str) -> Any:
        text = output.strip()
        if text.startswith("```") and text.endswith("```"):
            lines = text.splitlines()
            text = "\n".join(lines[1:-1]).strip()
        try:
            return json.loads(text)
        except json.JSONDecodeError as error:
            raise ReplicateAPIError("Model returned invalid JSON") from error
