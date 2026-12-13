import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import pytest
from google.genai import errors

from app.clients import gemini
from app.clients.gemini import GeminiAPIError, GeminiClient, GeminiConfigurationError


@pytest.fixture
def sdk(monkeypatch):
    client = MagicMock()
    client.__enter__.return_value = client
    factory = MagicMock(return_value=client)
    monkeypatch.setattr(gemini.genai, "Client", factory)
    return client, factory


def test_same_model_for_generation_and_key_check(sdk, monkeypatch):
    client, factory = sdk
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    client.models.get.return_value = SimpleNamespace(name="models/gemini-3.5-flash-lite")
    client.models.generate_content.return_value = SimpleNamespace(text='{"action":"search"}')
    provider = GeminiClient.from_environment()

    assert provider.check_access()
    client.models.get.assert_called_once_with(model="gemini-3.5-flash-lite")
    client.models.generate_content.assert_not_called()

    assert provider.next_action("System instruction", "Фильм", []) == {"action": "search"}
    params = client.models.generate_content.call_args.kwargs
    assert params["model"] == "gemini-3.5-flash-lite"
    assert json.loads(params["contents"]) == {"movieInput": "Фильм", "toolHistory": []}
    assert params["config"].system_instruction == "System instruction"
    assert params["config"].response_mime_type == "application/json"
    assert params["config"].max_output_tokens == 2048
    assert factory.call_args.kwargs["http_options"].retry_options.attempts == 1
    assert factory.call_args.kwargs["vertexai"] is False


def test_missing_key_does_not_initialize_sdk(sdk, monkeypatch):
    _, factory = sdk
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    with pytest.raises(GeminiConfigurationError, match="GEMINI_API_KEY"):
        GeminiClient.from_environment()
    factory.assert_not_called()


def test_real_sdk_serializes_google_request_without_network(monkeypatch):
    original_factory = gemini.genai.Client
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, json={"candidates": [
            {"content": {"parts": [{"text": '{"movies":[]}'}]}, "finishReason": "STOP"},
        ]})

    def client_with_transport(*, http_options, **kwargs):
        return original_factory(
            **kwargs,
            http_options=http_options.model_copy(update={
                "client_args": {"transport": httpx.MockTransport(respond)},
            }),
        )

    monkeypatch.setattr(gemini.genai, "Client", client_with_transport)
    assert GeminiClient("dummy-key").generate_json("System", {"wish": "Test"}) == {"movies": []}
    request, = requests
    assert request.method == "POST"
    assert request.url.host == "generativelanguage.googleapis.com"
    assert request.url.path.endswith("/models/gemini-3.5-flash-lite:generateContent")
    assert request.headers["x-goog-api-key"] == "dummy-key"
    assert json.loads(request.content)["generationConfig"]["responseMimeType"] == "application/json"


@pytest.mark.parametrize("text", ["", "invalid json"])
def test_empty_and_malformed_output_are_rejected(sdk, text):
    client, _ = sdk
    client.models.generate_content.return_value = SimpleNamespace(text=text)
    with pytest.raises(GeminiAPIError):
        GeminiClient("test-key").generate_json("System", {})


@pytest.mark.parametrize("failure,message", [
    (errors.ServerError(503, {"error": {"message": "private-fixture"}}), "HTTP 503"),
    (httpx.ReadTimeout("private-fixture"), "timed out"),
])
def test_request_errors_are_safe_and_not_retried(sdk, failure, message):
    client, _ = sdk
    client.models.generate_content.side_effect = failure
    with pytest.raises(GeminiAPIError, match=message) as caught:
        GeminiClient("test-key").generate_text("System", {})
    assert "private-fixture" not in str(caught.value)
    client.models.generate_content.assert_called_once()
