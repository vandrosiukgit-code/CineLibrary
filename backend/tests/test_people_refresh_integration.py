import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app.clients.tmdb import TMDBAPIError, TMDBClient
from app.main import create_app
from app.services.filmography import FilmographyService


def test_filmography_open_starts_refresh_after_response(tmp_path, monkeypatch):
    app = create_app(tmp_path / "movies.db")
    response_sent = False
    calls = []

    async def observe_response(scope, receive, send):
        async def track(message):
            nonlocal response_sent
            await send(message)
            if message["type"] == "http.response.body" and not message.get("more_body", False):
                response_sent = True

        await app(scope, receive, track)

    def transport(url, _headers, _timeout):
        if "/combined_credits?" in url:
            return {"cast": [], "crew": []}
        assert response_sent
        calls.append(url)
        return {
            "id": 202, "name": "Updated",
            "movie_credits": {"cast": [{"id": 45, "title": "Movie", "credit_id": "c45"}], "crew": []},
        }

    monkeypatch.setattr(TMDBClient, "from_environment", lambda: TMDBClient("mock", transport=transport))
    with TestClient(observe_response) as browser:
        repo = app.state.people_repository
        opened, _ = repo.upsert_person({"id": 201, "name": "Opened"})
        target, _ = repo.upsert_person({"id": 202, "name": "Old", "biography": "Existing biography"})
        with repo.database.connect() as db:
            db.execute("UPDATE people SET next_refresh_at = '2001-01-01'")

        assert browser.get("/api/people/99999").status_code == 404
        assert calls == []
        monkeypatch.setenv("CINELIBRARY_PEOPLE_REFRESH", "0")
        assert browser.get(f"/api/people/{opened}").status_code == 200
        assert calls == []
        monkeypatch.delenv("CINELIBRARY_PEOPLE_REFRESH")
        response_sent = False
        assert browser.get(f"/api/people/{opened}").status_code == 200
        assert len(calls) == 1 and "/person/202?" in calls[0]
        assert repo.get_person(opened)["next_refresh_at"] == "2001-01-01"
        assert repo.get_person(target)["display_name"] == "Updated"
        assert repo.get_person(target)["biography"] == "Existing biography"
        assert repo.get_person(target)["next_refresh_at"] > "2001-01-01"
        assert browser.get(f"/api/people/{opened}").status_code == 200
        assert len(calls) == 1

        def offline(*_):
            raise TMDBAPIError("Offline")

        monkeypatch.setattr(TMDBClient, "from_environment", lambda: TMDBClient("mock", transport=offline))
        fallback = browser.get(f"/api/people/{target}").json()
        assert fallback["filmography"][0]["tmdbMovieId"] == 45
        assert fallback["filmography"][0]["localMovieId"] is None


def test_refresh_preserves_user_data_and_rolls_back_partial_or_failed_write(tmp_path):
    app = create_app(tmp_path / "movies.db")
    with TestClient(app):
        repo = app.state.people_repository
        filmography = app.state.filmography
        target, _ = repo.upsert_person({"id": 202, "name": "Old"})
        with repo.database.connect() as db:
            db.execute(
                "INSERT INTO movies (id, tmdb_id, title, original_title, release_year) "
                "VALUES (1, 45, 'Local movie', 'Local movie', 2020)"
            )
            db.execute("INSERT INTO movie_user_data (movie_id, library_owner_id) VALUES (1, 1)")
            db.execute("UPDATE people SET last_refreshed_at = '2000-01-01' WHERE id = ?", (target,))
            db.execute(
                """INSERT INTO person_filmography
                   (person_id, credit_key, tmdb_movie_id, credit_kind, title, original_title, poster_url)
                   VALUES (?, 'legacy', 45, 'cast', 'Old title', 'Original title', '/old.jpg')""",
                (target,),
            )
        person = repo.get_person(target)
        initial = repo.get_legacy_filmography(target)
        bundle = {
            "id": 202, "name": "Updated",
            "movie_credits": {"cast": [{"id": 45, "title": "New title"}], "crew": []},
        }
        key = ("person", 202)
        assert filmography._load(key, lambda: ["old cached list"]) == ["old cached list"]

        assert not filmography.save_refreshed_person(person, {**bundle, "movie_credits": {"cast": []}})
        assert repo.get_person(target) == person
        assert repo.get_legacy_filmography(target) == initial

        with repo.database.connect() as db:
            db.execute(
                """CREATE TRIGGER reject_filmography_update BEFORE UPDATE ON person_filmography
                   BEGIN SELECT RAISE(ABORT, 'test rollback'); END"""
            )
            before = {
                table: db.execute(f"SELECT * FROM {table}").fetchall()
                for table in ("movies", "movie_user_data", "movie_credits")
            }
        with pytest.raises(sqlite3.IntegrityError, match="test rollback"):
            filmography.save_refreshed_person(person, bundle)
        assert repo.get_person(target) == person
        assert repo.get_legacy_filmography(target) == initial
        assert filmography._load(key, lambda: ["unexpected"]) == ["old cached list"]

        with repo.database.connect() as db:
            db.execute("DROP TRIGGER reject_filmography_update")
        assert filmography.save_refreshed_person(person, bundle)
        assert filmography._load(key, lambda: ["fresh list"]) == ["fresh list"]
        credits = repo.get_legacy_filmography(target)
        assert len(credits) == 1
        assert (credits[0]["title"], credits[0]["original_title"], credits[0]["poster_url"]) == (
            "New title", "Original title", "/old.jpg",
        )
        assert not filmography.save_refreshed_person(person, {**bundle, "name": "Stale response"})
        assert repo.get_person(target)["name"] == "Updated"
        with repo.database.connect() as db:
            assert before == {table: db.execute(f"SELECT * FROM {table}").fetchall() for table in before}


def test_stale_inflight_result_cannot_repopulate_refreshed_cache():
    service = FilmographyService(Mock())
    key = ("person", 202)
    entered, release = Event(), Event()

    def old_fetch():
        entered.set()
        assert release.wait(5)
        return ["before refresh"]

    with ThreadPoolExecutor() as executor:
        pending = executor.submit(service._load, key, old_fetch)
        try:
            assert entered.wait(5)
            assert service.save_refreshed_person(
                {"id": 1, "tmdb_id": 202},
                {"id": 202, "name": "Name", "movie_credits": {"cast": [], "crew": []}},
            )
            assert service._load(key, lambda: ["after refresh"]) == ["after refresh"]
        finally:
            release.set()
        assert pending.result() == ["before refresh"]
        assert service._load(key, lambda: ["unexpected fetch"]) == ["after refresh"]
