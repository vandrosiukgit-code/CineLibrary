import io
import json
import os
from contextlib import closing
from dataclasses import replace
from shutil import copyfile
from urllib.error import HTTPError, URLError

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.clients.gemini import GeminiAPIError, GeminiClient
from app import database as database_module
from app.database import MovieDatabase, SQL_DIR
from app.services.external_integrations import INTEGRATIONS


API = "/api/settings/integrations"


@pytest.fixture
def client(monkeypatch, tmp_path):
    for key in ("GEMINI_API_KEY", "REPLICATE_API_TOKEN", "TMDB_READ_ACCESS_TOKEN"):
        monkeypatch.delenv(key, raising=False)
    with TestClient(create_app(tmp_path / "settings.db")) as test_client:
        yield test_client


def test_partial_updates_preserve_existing_credentials(client, monkeypatch):
    monkeypatch.setenv("TMDB_READ_ACCESS_TOKEN", "env-fixture")
    items = client.get(API).json()
    assert [(item["id"], item["configured"]) for item in items] == [("gemini", False), ("tmdb", True)]
    assert client.put(f"{API}/replicate", json={"token": "legacy-fixture"}).status_code == 204
    assert client.put(f"{API}/gemini", json={"token": "first-fixture"}).status_code == 204
    assert os.environ["TMDB_READ_ACCESS_TOKEN"] == "env-fixture"
    assert client.put(f"{API}/tmdb", json={"token": "second-fixture"}).status_code == 204
    assert client.put(f"{API}/gemini", json={"token": ""}).status_code == 422
    assert os.environ["GEMINI_API_KEY"] == "first-fixture"
    assert os.environ["REPLICATE_API_TOKEN"] == "legacy-fixture"
    assert os.environ["TMDB_READ_ACCESS_TOKEN"] == "second-fixture"
    assert all(item["configured"] for item in client.get(API).json())
    assert "fixture" not in client.get(API).text
    assert client.get("/api/settings/api-credentials").json()["tmdbConfigured"]
    assert client.put(f"{API}/other", json={"token": "x"}).status_code == 404
    assert client.put(f"{API}/tmdb", json={"url": "invalid"}).status_code == 422
    invalid = client.put(f"{API}/tmdb", json=["sensitive-fixture"])
    assert invalid.status_code == 422
    assert "sensitive-fixture" not in invalid.text


@pytest.mark.parametrize(("key", "module", "path", "result"), [
    ("replicate", "replicate", "/v1/account", {"username": "test"}),
    ("tmdb", "tmdb", "/3/authentication", {"success": True}),
])
def test_checks_only_read_auth_endpoint(client, monkeypatch, key, module, path, result):
    calls = []

    def respond(request, timeout):
        calls.append((request.method, request.full_url.split("?")[0], request.get_header("Authorization")))
        return io.BytesIO(json.dumps(result).encode())

    monkeypatch.setattr(f"app.clients.{module}.urlopen", respond)
    client.put(f"{API}/{key}", json={"token": "saved-fixture"})
    for fields in ({"token": "draft-fixture"}, {}):
        assert client.post(f"{API}/{key}/check", json=fields).status_code == 204
    assert [auth for _, _, auth in calls] == ["Bearer draft-fixture", "Bearer saved-fixture"]
    assert all(method == "GET" and url.endswith(path) for method, url, _ in calls)


@pytest.mark.parametrize("error", [
    HTTPError("mock", 401, "private-fixture", None, None),
    URLError("private-fixture"), TimeoutError("private-fixture"),
])
def test_failed_check_is_safe_and_does_not_save(client, monkeypatch, error):
    def fail(*args, **kwargs):
        raise error

    monkeypatch.setattr("app.clients.tmdb.urlopen", fail)
    response = client.post(f"{API}/tmdb/check", json={"token": "draft-fixture"})
    assert response.status_code == 422
    assert "fixture" not in response.text
    assert not client.get(API).json()[1]["configured"]


def test_gemini_check_handles_auth_error_without_saving(client, monkeypatch):
    def fail(instance):
        raise GeminiAPIError("private-fixture", status_code=403)

    monkeypatch.setattr(GeminiClient, "check_access", fail)
    response = client.post(f"{API}/gemini/check", json={"token": "draft-fixture"})
    assert response.status_code == 422
    assert "fixture" not in response.text
    assert not client.get(API).json()[0]["configured"]


def test_gemini_migration_preserves_legacy_credentials(tmp_path, monkeypatch):
    previous_sql = tmp_path / "schema_021"
    previous_sql.mkdir()
    for migration in SQL_DIR.glob("[0-9][0-9][0-9]_*.sql"):
        if int(migration.name.split("_", 1)[0]) <= 21:
            copyfile(migration, previous_sql / migration.name)
    database = MovieDatabase(tmp_path / "settings.db")
    with monkeypatch.context() as scoped:
        scoped.setattr(database_module, "SQL_DIR", previous_sql)
        database.initialize()
        with closing(database.connect()) as connection, connection:
            connection.execute(
                "INSERT INTO api_credentials (id, replicate_api_token, tmdb_read_access_token) VALUES (1, ?, ?)",
                ("legacy-fixture", "tmdb-fixture"),
            )
    database.initialize()
    database.initialize()
    with closing(database.connect()) as connection:
        row = connection.execute(
            "SELECT replicate_api_token, tmdb_read_access_token, gemini_api_key FROM api_credentials"
        ).fetchone()
        assert tuple(row) == ("legacy-fixture", "tmdb-fixture", "")
    assert len(list(tmp_path.glob("settings.db.pre-022-*.bak"))) == 1


def test_registry_drives_public_form(client, monkeypatch):
    monkeypatch.setitem(INTEGRATIONS, "test", replace(INTEGRATIONS["tmdb"], name="Test adapter"))
    item = client.get(API).json()[-1]
    assert item["id"] == "test"
    assert item["credentialFields"][0]["type"] == "password"
