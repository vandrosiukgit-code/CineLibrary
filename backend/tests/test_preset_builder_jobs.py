import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Event
from time import monotonic, sleep

import pytest
from fastapi.testclient import TestClient

from app.database import MovieDatabase
from app.main import create_app
from app.repositories.movies import MovieRepository
from app.services.preset_builder_jobs import PresetBuilderJobs


def seed_works(database, ids, *, watched=False, confirmed=True, overview="Описание"):
    with closing(database.connect()) as connection, connection:
        for movie_id in ids:
            connection.execute(
                """INSERT INTO movies (id, tmdb_id, title, original_title, release_year, overview)
                   VALUES (?, ?, ?, ?, 2020, ?)""",
                (movie_id, movie_id, f"Фильм {movie_id}", f"Film {movie_id}", overview),
            )
            connection.execute(
                "INSERT INTO movie_user_data (movie_id, library_owner_id, watched, comment) VALUES (?, 1, ?, 'private')",
                (movie_id, watched),
            )
            if confirmed:
                connection.execute(
                    """INSERT INTO movie_sources (movie_id, source_name, source_url, checked_at)
                       VALUES (?, 'TMDB', ?, CURRENT_TIMESTAMP)""", (movie_id, f"https://www.themoviedb.org/movie/{movie_id}"),
                )


def read_rows(database, table):
    assert table in {"preset_builder_jobs", "preset_builder_watches", "test_publication"}
    with closing(database.connect()) as connection:
        return [dict(row) for row in connection.execute(f"SELECT * FROM {table} ORDER BY rowid")]


def noop_publication(_connection):
    pass


def test_startup_and_manual_watches_trigger_only_on_five_new_ids(tmp_path, monkeypatch):
    monkeypatch.setenv("CINELIBRARY_PRESET_MIN_WATCHED", "5")
    database = MovieDatabase(tmp_path / "movies.db")
    database.initialize()
    seed_works(database, range(1, 6), watched=True)
    seed_works(database, range(6, 14))
    seed_works(database, [14], confirmed=False)
    app = create_app(database.path)
    with TestClient(app) as client:
        jobs = app.state.preset_builder_jobs
        [initial] = read_rows(database, "preset_builder_jobs")
        assert initial["status"] == "queued"
        snapshot = json.loads(initial["snapshot_json"])
        assert [work["tmdbId"] for work in snapshot["watched"]] == list(range(1, 6))
        assert snapshot["watched"][0]["personalRating"] is None
        assert "private" not in initial["snapshot_json"]
        assert snapshot["watchEvents"] == []
        jobs.run_once(lambda _job: noop_publication)

        def patch(movie_id, **payload):
            return client.patch(f"/api/movies/{movie_id}/user-data", json=payload)

        assert patch(13, watched=True, tagCodes=["missing"]).status_code == 422
        app.state.movie_repository.update_user_data(11, {"watched": True}, watch_source="import")
        assert patch(11, watched=False).status_code == 200
        assert patch(11, watched=True).status_code == 200
        assert patch(12, personalRating=4).status_code == 200
        assert patch(14, watched=True).status_code == 200
        for movie_id in range(6, 10):
            assert patch(movie_id, watched=True).status_code == 200
        for value in (True, False, True):
            assert patch(6, watched=value).status_code == 200
        assert jobs.schedule() is None
        assert len(read_rows(database, "preset_builder_jobs")) == 1

        assert patch(10, watched=True).status_code == 200
        deadline = monotonic() + 3
        while len(rows := read_rows(database, "preset_builder_jobs")) < 2 and monotonic() < deadline:
            sleep(0.01)
        assert len(rows) == 2 and rows[-1]["status"] == "queued"
        watches = {row["tmdb_id"]: row["source"] for row in read_rows(database, "preset_builder_watches")}
        assert watches == {**dict.fromkeys(range(1, 6), "baseline"), **dict.fromkeys(range(6, 11), "manual"), 11: "import"}
        assert [event["tmdbId"] for event in json.loads(rows[-1]["snapshot_json"])["watchEvents"]] == list(range(6, 11))

    with TestClient(create_app(database.path)):
        assert read_rows(database, "preset_builder_jobs") == rows


def test_builder_waits_for_confirmed_works_with_features(tmp_path):
    database = MovieDatabase(tmp_path / "movies.db")
    database.initialize()
    seed_works(database, [1], watched=True, overview="")
    seed_works(database, [2], watched=True, confirmed=False)
    seed_works(database, [3], watched=True)
    jobs = PresetBuilderJobs(database, minimum_watched=2)
    assert jobs.schedule() is None
    seed_works(database, [4], watched=True)
    assert jobs.schedule() is not None
    [job] = read_rows(database, "preset_builder_jobs")
    assert [work["tmdbId"] for work in json.loads(job["snapshot_json"])["watched"]] == [3, 4]
    dispatched = Event()
    restarted = PresetBuilderJobs(MovieDatabase(database.path), minimum_watched=2)
    restarted.start(lambda _job: lambda _connection: dispatched.set())
    try:
        assert dispatched.wait(3)
    finally:
        restarted.stop()
    [recovered] = read_rows(database, "preset_builder_jobs")
    assert recovered["id"] == job["id"] and recovered["status"] == "succeeded"


def test_concurrent_marks_coalesce_and_new_watches_survive_running_job(tmp_path):
    database = MovieDatabase(tmp_path / "movies.db")
    database.initialize()
    seed_works(database, [1], watched=True)
    seed_works(database, range(2, 19))
    movies = MovieRepository(database)
    jobs = PresetBuilderJobs(database, minimum_watched=1)
    jobs.run_once(lambda _job: noop_publication)

    def mark(movie_id):
        movies.update_user_data(movie_id, {"watched": True}, watch_source="manual")

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(mark, [*range(2, 14), 2, 3, 4]))
        assert sum(job_id is not None for job_id in pool.map(lambda _: jobs.schedule(), range(8))) == 1
        [active] = [item for item in pool.map(lambda _: jobs.claim(), range(8)) if item is not None]

    assert {event["tmdbId"] for event in active.snapshot["watchEvents"]} == set(range(2, 14))
    for movie_id in range(14, 19):
        mark(movie_id)
    assert jobs.schedule() is None
    assert jobs.complete(active, noop_publication)
    assert jobs.schedule() is not None
    next_job = jobs.claim()
    assert [event["tmdbId"] for event in next_job.snapshot["watchEvents"]] == list(range(14, 19))
    assert len(next_job.snapshot["watched"]) == 18


def test_expired_lease_is_recovered_and_publication_rolls_back_with_checkpoint(tmp_path):
    database = MovieDatabase(tmp_path / "movies.db")
    database.initialize()
    seed_works(database, [1], watched=True)
    with closing(database.connect()) as connection, connection:
        connection.execute("CREATE TABLE test_publication (name TEXT)")
    now = 1000
    jobs = PresetBuilderJobs(database, minimum_watched=1, clock=lambda: now)
    assert jobs.schedule() is not None
    interrupted = jobs.claim()
    restarted = PresetBuilderJobs(MovieDatabase(database.path), minimum_watched=1, clock=lambda: now)
    assert restarted.claim() is None
    now += restarted.LEASE_SECONDS - 1
    assert jobs.renew(interrupted)
    now += 1
    assert restarted.claim() is None
    now += restarted.LEASE_SECONDS - 1
    attempt = restarted.claim()
    assert attempt.id == interrupted.id and attempt.attempt == 2
    assert attempt.snapshot == interrupted.snapshot and attempt.lease_token != interrupted.lease_token
    assert not jobs.complete(interrupted, noop_publication)
    assert not jobs.renew(interrupted)

    def broken_publication(connection):
        connection.execute("INSERT INTO test_publication VALUES ('partial')")
        raise RuntimeError("publish failed")

    with pytest.raises(RuntimeError, match="publish failed"):
        restarted.complete(attempt, broken_publication)
    assert not read_rows(database, "test_publication")
    assert read_rows(database, "preset_builder_jobs")[0]["status"] == "running"
    assert restarted.complete(attempt, lambda conn: conn.execute("INSERT INTO test_publication VALUES ('complete')"))
    assert read_rows(database, "test_publication") == [{"name": "complete"}]
    assert read_rows(database, "preset_builder_jobs")[0]["status"] == "succeeded"


def test_failed_snapshot_backs_off_stops_and_can_be_retried(tmp_path):
    database = MovieDatabase(tmp_path / "movies.db")
    database.initialize()
    seed_works(database, [1], watched=True)
    now = 1000
    jobs = PresetBuilderJobs(database, minimum_watched=1, clock=lambda: now)
    attempts = []

    def failing(job):
        attempts.append(job.attempt)
        raise RuntimeError("private provider details")

    jobs.run_once(failing)
    now += 29
    jobs.run_once(failing)
    assert attempts == [1]
    now += 1
    jobs.run_once(failing)
    now += 60
    jobs.run_once(failing)
    now += 600
    jobs.run_once(failing)
    assert attempts == [1, 2, 3]
    [failed] = read_rows(database, "preset_builder_jobs")
    assert failed["status"] == "failed" and failed["last_error"] == "RuntimeError"
    assert jobs.retry_failed(failed["id"])
    jobs.run_once(lambda _job: noop_publication)
    [succeeded] = read_rows(database, "preset_builder_jobs")
    assert succeeded["status"] == "succeeded" and succeeded["attempts"] == 1
    assert succeeded["snapshot_json"] == failed["snapshot_json"]
