from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.routes.movies import router
from app.services.telegram_delivery import TelegramDeliveryError, TelegramDeliveryService


@pytest.fixture
def telegram(monkeypatch):
    service = TelegramDeliveryService(Mock())
    credentials = Mock(return_value=("saved-token", "42"))
    call = Mock()
    monkeypatch.setattr(service, "_credentials", credentials)
    monkeypatch.setattr(service, "_call", call)
    app = FastAPI()
    app.include_router(router)
    app.state.telegram_delivery = service
    with TestClient(app) as client:
        yield client, credentials, call


@pytest.mark.parametrize(
    ("chat", "name", "username"),
    [
        ({"type": "private", "first_name": "Анна", "last_name": "Иванова",
          "username": "anna"}, "Анна Иванова", "anna"),
        ({"type": "group", "title": "Группа"}, "Группа", None),
        ({"type": "supergroup", "title": "Киноклуб"}, "Киноклуб", None),
        ({"type": "channel", "title": "Канал"}, "Канал", None),
        ({"type": "private"}, None, None),
    ],
)
def test_saved_recipient(telegram, chat, name, username):
    client, _, call = telegram
    call.return_value = {"ok": True, "result": {"id": 42, **chat}}
    response = client.post("/api/movies/telegram-settings/recipient", json={})
    assert response.status_code == 200
    assert response.json() == {
        "chatId": "42", "name": name, "username": username, "type": chat["type"]
    }
    call.assert_called_once_with("saved-token", "getChat", {"chat_id": "42"})


@pytest.mark.parametrize(
    ("body", "token", "expected_token", "expected_chat"),
    [
        ({"chatId": "-10"}, "draft-token", "draft-token", "-10"),
        ({"chatId": "-10"}, None, "saved-token", "-10"),
        ({}, "draft-token", "draft-token", "42"),
    ],
)
def test_draft_recipient(telegram, body, token, expected_token, expected_chat):
    client, credentials, call = telegram
    call.return_value = {"ok": True, "result": {"id": int(expected_chat), "type": "group"}}
    headers = {"X-Telegram-Bot-Token": token} if token else {}
    response = client.post("/api/movies/telegram-settings/recipient", json=body, headers=headers)
    assert response.status_code == 200
    call.assert_called_once_with(expected_token, "getChat", {"chat_id": expected_chat})
    if token and body:
        credentials.assert_not_called()


@pytest.mark.parametrize("reply", [None, {"ok": False, "description": "draft-token"}])
def test_lookup_failure_does_not_expose_token(telegram, reply):
    client, _, call = telegram
    if reply is None:
        call.side_effect = TelegramDeliveryError("draft-token")
    else:
        call.return_value = reply
    response = client.post(
        "/api/movies/telegram-settings/recipient",
        json={"chatId": "42"},
        headers={"X-Telegram-Bot-Token": "draft-token"},
    )
    assert response.status_code == 502
    assert response.json() == {"detail": "Не удалось определить получателя"}


def test_discovery_returns_unique_named_chats_without_selecting_one(telegram):
    client, _, call = telegram
    private_chat = {"id": 42, "type": "private", "first_name": "Анна", "last_name": "Иванова"}
    call.side_effect = [
        {"ok": True},
        {"ok": True, "result": [
            {"message": {"chat": private_chat}},
            {"edited_message": {"chat": private_chat}},
            {"my_chat_member": {"chat": {"id": -11, "type": "supergroup", "title": "Киноклуб"}}},
            {"channel_post": {"chat": {"id": -12, "type": "channel", "title": "Анонсы"}}},
        ]},
    ]
    response = client.post("/api/movies/telegram-settings/chats", json={})
    assert response.status_code == 200
    assert response.json() == [
        {"chatId": "42", "label": "Анна Иванова", "type": "private"},
        {"chatId": "-12", "label": "Анонсы", "type": "channel"},
        {"chatId": "-11", "label": "Киноклуб", "type": "supergroup"},
    ]
    assert [item.args for item in call.call_args_list] == [
        ("saved-token", "getMe", {}),
        ("saved-token", "getUpdates", {"limit": "100", "timeout": "0"}),
    ]
