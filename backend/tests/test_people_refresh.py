import threading
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime

import pytest

from app.clients import tmdb
from app.database import MovieDatabase
from app.repositories.people import PeopleRepository
from app.services import people_refresh


@pytest.fixture
def refresh_setup(tmp_path, monkeypatch):
    database = MovieDatabase(tmp_path / "movies.db")
    database.initialize()
    repository = PeopleRepository(database)
    for tmdb_id in range(101, 106):
        person_id, _ = repository.upsert_person({"id": tmdb_id, "name": "Person"})
        if tmdb_id != 105:
            with database.connect() as connection:
                connection.execute(
                    "UPDATE people SET last_refreshed_at = ?, next_refresh_at = ? WHERE id = ?",
                    ("2000-01-01" if tmdb_id != 102 else "2000-02-01", "2001-01-01", person_id),
                )
    clock = [100.0]
    monkeypatch.setattr(people_refresh, "monotonic", lambda: clock[0])
    monkeypatch.setattr(people_refresh, "uniform", lambda *_: 0)
    monkeypatch.setattr(tmdb, "_background_paused_until", 0.0)
    return repository, people_refresh.PeopleRefresh(repository), clock


def use_client(monkeypatch, transport, token="demo"):
    monkeypatch.setattr(
        tmdb.TMDBClient, "from_environment",
        lambda: tmdb.TMDBClient(token, transport=transport),
    )


def test_due_people_exclude_opened_order_by_oldest_and_count_retries(refresh_setup, monkeypatch):
    repository, refresh, clock = refresh_setup
    calls, saved = [], []

    def transport(url, _headers, timeout):
        assert timeout == 10
        person_id = int(url.split("?")[0].rsplit("/", 1)[1])
        calls.append(person_id)
        if calls.count(person_id) == 1:
            raise tmdb.TMDBAPIError("Temporary", status_code=503)
        return {"id": person_id}

    use_client(monkeypatch, transport)
    opened = repository.find_by_tmdb_id(101)["id"]
    save = lambda person, bundle: saved.append((person["tmdb_id"], bundle["id"])) or True

    refresh.run(opened, save)
    assert calls == [103, 103, 104, 104]
    assert saved == [(103, 103), (104, 104)]
    clock[0] += 59
    refresh.run(opened, save)
    assert len(calls) == 4
    clock[0] += 1
    refresh.run(opened, save)
    assert calls[4:] == [103, 104]


@pytest.mark.parametrize("status, next_call", [(429, 180), (401, 60), (403, 60), (404, 60)])
def test_pause_and_recovery(refresh_setup, monkeypatch, status, next_call):
    repository, refresh, clock = refresh_setup
    calls = []

    def transport(url, _headers, _timeout):
        calls.append(url)
        if len(calls) == 1:
            raise tmdb.TMDBAPIError("Failure", status_code=status, retry_after="180")
        return {}

    use_client(monkeypatch, transport)
    opened = repository.find_by_tmdb_id(101)["id"]
    refresh.run(opened, lambda *_: True)
    if status == 404:
        assert len(calls) == 2
        assert "/person/104?" in calls[1]
    else:
        assert len(calls) == 1
    clock[0] += next_call - 1
    refresh.run(opened, lambda *_: True)
    count = len(calls)
    clock[0] += 1
    refresh.run(opened, lambda *_: True)
    if status in (401, 403):
        assert len(calls) == count
        use_client(monkeypatch, transport, token="new-demo")
        clock[0] += 60
        refresh.run(opened, lambda *_: True)
    assert len(calls) > count
    if status == 404:
        assert all("/person/103?" not in url for url in calls[1:])


def test_retry_after_formats_and_http_header(monkeypatch):
    assert tmdb.retry_after_seconds("120") == 120
    assert tmdb.retry_after_seconds("invalid") is None
    future = format_datetime(datetime.now(timezone.utc) + timedelta(seconds=120), usegmt=True)
    assert 118 < tmdb.retry_after_seconds(future) <= 120

    def fail(request, timeout):
        raise tmdb.HTTPError(request.full_url, 429, "Too many", {"Retry-After": future}, None)

    monkeypatch.setattr(tmdb, "urlopen", fail)
    with pytest.raises(tmdb.TMDBAPIError) as caught:
        tmdb.TMDBClient("demo").get_person_bundle(103, background=True)
    assert caught.value.retry_after == future


def test_foreground_rate_limit_pauses_background(refresh_setup, monkeypatch):
    repository, refresh, clock = refresh_setup
    calls = []
    monkeypatch.setattr(tmdb, "monotonic", lambda: clock[0])

    def transport(url, _headers, _timeout):
        calls.append(url)
        if "/movie/" in url:
            raise tmdb.TMDBAPIError("Too many", status_code=429, retry_after="90")
        return {}

    use_client(monkeypatch, transport)
    with pytest.raises(tmdb.TMDBAPIError):
        tmdb.TMDBClient("demo", transport=transport).get_movie_details(42)
    opened = repository.find_by_tmdb_id(101)["id"]
    refresh.run(opened, lambda *_: True)
    clock[0] += 60
    refresh.run(opened, lambda *_: True)
    assert len(calls) == 1
    clock[0] += 60
    refresh.run(opened, lambda *_: True)
    assert len(calls) == 3


def test_no_due_people_make_no_request(refresh_setup, monkeypatch):
    repository, refresh, _ = refresh_setup
    with repository.database.connect() as connection:
        connection.execute("UPDATE people SET next_refresh_at = '9999-01-01'")

    def unexpected_request(*_):
        pytest.fail("No TMDB request expected")

    use_client(monkeypatch, unexpected_request)
    refresh.run(1, unexpected_request)


def test_competing_requests_and_shutdown(refresh_setup, monkeypatch):
    repository, refresh, clock = refresh_setup
    entered, release = threading.Event(), threading.Event()
    calls, saved = [], []

    def transport(url, _headers, _timeout):
        calls.append(url)
        if "/person/" in url:
            entered.set()
            assert release.wait(5)
        return {}

    use_client(monkeypatch, transport)
    opened = repository.find_by_tmdb_id(101)["id"]
    save = lambda person, _: saved.append(person["id"]) or True
    foreground = tmdb.TMDBClient("demo", transport=transport)
    with monkeypatch.context() as patch:
        patch.setattr(tmdb, "_foreground_requests", 1)
        refresh.run(opened, save)
        assert calls == []
    clock[0] += 60
    thread = threading.Thread(target=refresh.run, args=(opened, save))
    thread.start()
    try:
        assert entered.wait(5)
        refresh.run(opened, save)
        assert len(calls) == 1
        assert foreground.get_movie_details(42) == {}
        refresh.stop()
    finally:
        release.set()
        thread.join(5)
    assert not thread.is_alive()
    refresh.run(opened, save)
    assert len(calls) == 2
    assert saved == []
