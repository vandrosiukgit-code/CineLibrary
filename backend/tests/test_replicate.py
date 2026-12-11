import io
import json
from types import SimpleNamespace
from unittest.mock import Mock
from urllib.error import HTTPError

import pytest

from app.clients import replicate
from app.clients.replicate import ReplicateAPIError, ReplicateClient


def response(**data):
    return io.BytesIO(json.dumps(data).encode("utf-8"))


@pytest.mark.parametrize("model", ["openai/gpt-5-nano", "openai/gpt-5-mini"])
def test_documented_payload_and_output(monkeypatch, model):
    monkeypatch.setenv("REPLICATE_API_TOKEN", "test-token")
    monkeypatch.delenv("REPLICATE_BASE_URL", raising=False)
    monkeypatch.setenv("REPLICATE_MODEL", "google/gemini-3-flash")
    monkeypatch.setenv("GEMINI_THINKING_LEVEL", "invalid")
    send = Mock(return_value=response(status="succeeded", output=["", "```json\n", '{"title":', '"Фильм"}', "\n```"]))
    monkeypatch.setattr(replicate, "urlopen", send)
    client = ReplicateClient.from_environment(model=model)
    if model == "openai/gpt-5-nano":
        result = client.next_action("Инструкция", "Фильм", [])
        prompt = {"movieInput": "Фильм", "toolHistory": []}
        limit = 2048
    else:
        result = client.generate_json("Инструкция", {"wish": "Фильм"}, max_output_tokens=8192)
        prompt = {"wish": "Фильм"}
        limit = 8192
    assert result == {"title": "Фильм"}
    send.assert_called_once()
    request = send.call_args.args[0]
    assert request.method == "POST"
    assert request.full_url == f"https://api.replicate.com/v1/models/{model}/predictions"
    assert request.get_header("Authorization") == "Bearer test-token"
    assert request.get_header("Prefer") == "wait"
    assert json.loads(request.data) == {"input": {
        "prompt": json.dumps(prompt, ensure_ascii=False),
        "system_prompt": "Инструкция",
        "reasoning_effort": "minimal",
        "max_completion_tokens": limit,
    }}


def test_polls_with_remaining_time_from_initial_post(monkeypatch):
    url = "https://api.replicate.com/v1/predictions/example"
    clock = [0.0]
    replies = iter([
        response(status="starting", urls={"get": url}),
        response(status="processing", urls={"get": url}),
        response(status="succeeded", output="result"),
    ])

    def sleep(seconds):
        clock[0] += seconds

    def exchange(request, *, timeout):
        sleep(2 if request.method == "POST" else 1)
        return next(replies)

    send = Mock(side_effect=exchange)
    monkeypatch.setattr(replicate, "time", SimpleNamespace(monotonic=lambda: clock[0], sleep=sleep))
    monkeypatch.setattr(replicate, "urlopen", send)
    assert ReplicateClient("token", timeout=10).generate_text("system", {}) == "result"
    assert [c.args[0].method for c in send.call_args_list] == ["POST", "GET", "GET"]
    assert [c.kwargs["timeout"] for c in send.call_args_list] == [10, 7.5, 6]
    assert all(c.args[0].full_url == url for c in send.call_args_list[1:])


@pytest.mark.parametrize("status", ["failed", "canceled", "aborted", "unexpected"])
def test_stops_on_terminal_or_unknown_status(monkeypatch, status):
    send = Mock(return_value=response(status=status, error="private upstream text"))
    monkeypatch.setattr(replicate, "urlopen", send)
    with pytest.raises(ReplicateAPIError, match="status") as error:
        ReplicateClient("token").generate_text("system", {})
    assert "private" not in str(error.value)
    send.assert_called_once()


def test_pending_prediction_needs_status_url(monkeypatch):
    send = Mock(return_value=response(status="starting"))
    monkeypatch.setattr(replicate, "urlopen", send)
    with pytest.raises(ReplicateAPIError, match="no prediction status URL"):
        ReplicateClient("token").generate_text("system", {})
    send.assert_called_once()


@pytest.mark.parametrize("code", [401, 403, 410, 429, 500, 503])
def test_http_errors_never_retry_creation(monkeypatch, caplog, code):
    send = Mock(side_effect=HTTPError("mock", code, "private upstream text", None, None))
    monkeypatch.setattr(replicate, "urlopen", send)
    with pytest.raises(ReplicateAPIError, match=f"HTTP {code}") as error:
        ReplicateClient("private-token").generate_text("private prompt", {})
    assert "private" not in str(error.value) + caplog.text
    if code == 410:
        assert "no longer available" in str(error.value)
    send.assert_called_once()


@pytest.mark.parametrize("during_poll", [False, True])
def test_io_timeout_never_retries_post(monkeypatch, during_poll):
    pending = response(status="starting", urls={"get": "https://api.replicate.com/v1/predictions/example"})
    error = TimeoutError("private")
    send = Mock(side_effect=[pending, error] if during_poll else [error])
    monkeypatch.setattr(replicate, "urlopen", send)
    monkeypatch.setattr(replicate.time, "sleep", Mock())
    with pytest.raises(ReplicateAPIError, match="timed out"):
        ReplicateClient("token").generate_text("system", {})
    assert [c.args[0].method for c in send.call_args_list] == (["POST", "GET"] if during_poll else ["POST"])


@pytest.mark.parametrize(("output", "message"), [
    ([], "empty model output"),
    (["", " "], "empty model output"),
    ([1], "unexpected model output"),
    (None, "unexpected model output"),
    ("not JSON", "invalid JSON"),
    (['{"unfinished":'], "invalid JSON"),
    ("[]", "must be a JSON object"),
])
def test_rejects_invalid_command_response(monkeypatch, output, message):
    monkeypatch.setattr(replicate, "urlopen", Mock(return_value=response(status="succeeded", output=output)))
    with pytest.raises(ReplicateAPIError, match=message):
        ReplicateClient("token").next_action("system", "film", [])
