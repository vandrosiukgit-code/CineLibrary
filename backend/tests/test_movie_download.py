import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from shutil import copyfile
from sqlite3 import connect
from sqlite3 import OperationalError
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app.clients.tmdb import TMDBAPIError, TMDBClient, TMDBConfigurationError
from app.database import MovieDatabase, SQL_DIR
from app.main import create_app
from app.repositories.movies import MovieRepository
from app.repositories.recommendation_sessions import RecommendationSessionNotFoundError
from app.schemas.movies import MovieDraftImportRequest
from app.services.movie_card_builder import MovieCardBuilder
from app.services.telegram_delivery import TelegramDeliveryError, TelegramDeliveryService
from tests.test_filmography import snapshot
from tests.test_movie_librarian import FakeTMDB


REQUESTS = "/api/movies/download-requests"
SEED = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"
TELEGRAM_SUCCESS = {"ok": True, "result": {"message_id": 101}}
TELEGRAM_REFUSAL = {"ok": False, "description": "Demo delivery refused"}


def recommendation_session(client, movie_ids):
    with client.app.state.movie_repository.database.connect() as connection:
        connection.execute("UPDATE movie_files SET status = 'missing'")
    return client.app.state.recommendation_sessions.create(
        profile={}, prompt="", recommendations=[
            {"id": str(movie_id), "librarian_result": SimpleNamespace(
                status="already_exists", existing_movie_id=movie_id,
            )} for movie_id in movie_ids
        ],
    )


@pytest.fixture
def download_tmdb(monkeypatch):
    tmdb = Mock(spec=TMDBClient)
    tmdb.get_movie_details.side_effect = lambda tmdb_id: FakeTMDB().get_movie_bundle(tmdb_id)["localized"]
    monkeypatch.setattr(TMDBClient, "from_environment", Mock(return_value=tmdb))
    return tmdb


@pytest.fixture
def download_client(tmp_path, monkeypatch, download_tmdb):
    telegram = Mock()
    monkeypatch.setattr(TelegramDeliveryService, "_call", telegram)
    app = create_app(tmp_path / "movies-test.db", seed_path=SEED)
    with TestClient(app) as client:
        app.state.telegram_delivery.save_settings("demo-token", "demo-chat")
        yield client, telegram


def test_successful_download_request_preserves_existing_movie_state(download_client):
    client, telegram = download_client
    telegram.side_effect = [
        {"ok": True, "result": [{"message_id": 101}] * 3},
        {"ok": True, "result": {"message_id": 102}},
    ]
    before = {movie_id: client.get(f"/api/movies/{movie_id}").json() for movie_id in (1, 3, 4)}

    response = client.post(
        f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [335984, 438631, 264660]}
    )

    assert response.status_code == 201
    for result in response.json():
        movie_id = result["movie"]["id"]
        assert client.get(f"/api/movies/{movie_id}").json() == before[movie_id]
        assert result["downloadRequest"]["telegramMessageId"] == 101
    assert len(client.get(REQUESTS).json()) == 3
    album, text = telegram.call_args_list
    assert album.args[1] == "sendMediaGroup"
    assert text.args[1] == "sendMessage"
    media = json.loads(album.args[2]["media"])
    assert "Бегущий по лезвию 2049 - Blade Runner 2049 (2017) [CL-000001]" in media[0]["caption"]


def test_recommendation_download_refusal_and_retry_with_poster(download_client):
    client, telegram = download_client
    session = recommendation_session(client, [3])
    url = f"/api/agents/movie-recommender/sessions/{session}/promote-many"
    payload = {"recommendationIds": ["3"]}
    before = client.get("/api/movies/3").json()

    telegram.return_value = TELEGRAM_REFUSAL
    assert client.post(url, json=payload).status_code == 502
    assert client.get(REQUESTS).json() == []

    telegram.reset_mock()
    telegram.return_value = TELEGRAM_SUCCESS
    assert client.post(url, json=payload).status_code == 200
    telegram.assert_called_once()
    assert telegram.call_args.args[1] == "sendPhoto"
    assert client.get("/api/movies/3").json() == before


def test_retry_request_preserves_interrupted_status(download_client):
    client, telegram = download_client
    with client.app.state.movie_repository.database.connect() as connection:
        connection.execute("INSERT INTO movie_files(movie_id,status,observation) "
                           "VALUES (4,'missing','interrupted')")
    telegram.return_value = TELEGRAM_SUCCESS
    response = client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [264660]})
    assert response.status_code == 201
    assert client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [264660]}).status_code == 201
    assert telegram.call_count == 2
    assert client.get("/api/movies/4").json()["availability"] == "interrupted"


def test_active_request_is_reused_after_restart_and_in_batch(download_client):
    client, telegram = download_client
    telegram.side_effect = [TELEGRAM_SUCCESS, {"ok": True, "result": {"message_id": 102}}]
    url = f"{REQUESTS}/by-tmdb"
    first = client.post(url, json={"tmdbMovieIds": [335984]})
    assert first.status_code == 201
    original = first.json()[0]["downloadRequest"]

    with TestClient(create_app(client.app.state.movie_repository.database.path)) as restarted:
        assert restarted.get(REQUESTS).json() == [original]
        repeated = restarted.post(url, json={"tmdbMovieIds": [335984]})
        assert repeated.status_code == 201
        assert repeated.json()[0]["downloadRequest"] == original
        telegram.assert_called_once()
        batch = restarted.post(url, json={"tmdbMovieIds": [329865, 335984], "preferPosters": True})
        assert batch.status_code == 201
        assert [item["downloadRequest"]["telegramMessageId"] for item in batch.json()] == [102, 101]
        assert not restarted.app.state.movie_repository.get_download_attempts([335984, 329865])
    assert telegram.call_count == 2


@pytest.mark.parametrize("status", ["completed", "cancelled"])
def test_historical_request_does_not_block_a_new_request(download_client, status):
    client, telegram = download_client
    telegram.return_value = TELEGRAM_SUCCESS
    url = f"{REQUESTS}/by-tmdb"
    payload = {"tmdbMovieIds": [335984]}
    assert client.post(url, json=payload).status_code == 201
    repository = client.app.state.movie_repository
    with closing(repository.database.connect()) as connection, connection:
        connection.execute("UPDATE movie_download_requests SET status = ?", (status,))
    assert client.get(REQUESTS).json() == []
    assert client.post(url, json=payload).status_code == 201
    assert telegram.call_count == 2


@pytest.mark.parametrize("size", [1, 5])
def test_download_by_tmdb_from_previous_results_after_restart(download_client, size):
    client, telegram = download_client
    session = recommendation_session(client, range(1, size + 1))
    tmdb_ids = [client.get(f"/api/movies/{index}").json()["tmdbId"] for index in range(1, size + 1)]
    database_path = client.app.state.movie_repository.database.path
    with TestClient(create_app(database_path)) as restarted:
        with pytest.raises(RecommendationSessionNotFoundError):
            restarted.app.state.recommendation_sessions.get(session)
        rejected = restarted.post(f"{REQUESTS}/by-tmdb", json={
            "tmdbMovieIds": [1, 2, 3, 4, 5, 6], "preferPosters": True,
        })
        assert rejected.status_code == 422
        telegram.assert_not_called()
        if size == 1:
            telegram.return_value = TELEGRAM_SUCCESS
        else:
            telegram.side_effect = [
                {"ok": True, "result": [{"message_id": index} for index in range(10, 15)]},
                TELEGRAM_SUCCESS,
            ]

        response = restarted.post(f"{REQUESTS}/by-tmdb", json={
            "tmdbMovieIds": tmdb_ids, "preferPosters": True,
        })

    assert response.status_code == 201, response.text
    assert [item["downloadRequest"]["tmdbMovieId"] for item in response.json()] == tmdb_ids
    if size == 1:
        assert telegram.call_args_list[0].args[1] == "sendPhoto"
    else:
        album, text = telegram.call_args_list
        assert album.args[1] == "sendMediaGroup"
        assert len(json.loads(album.args[2]["media"])) == 5
        assert text.args[1] == "sendMessage"


def test_recommendation_download_sends_five_posters_and_rejects_six(download_client):
    client, telegram = download_client
    session = recommendation_session(client, [1, 2, 3, 4, 5])
    url = f"/api/agents/movie-recommender/sessions/{session}/promote-many"
    ids = [str(movie_id) for movie_id in range(1, 6)]
    assert client.post(url, json={"recommendationIds": ids + ["6"]}).status_code == 422
    telegram.assert_not_called()
    telegram.side_effect = [
        {"ok": True, "result": [{"message_id": number} for number in range(10, 15)]},
        TELEGRAM_SUCCESS,
    ]

    result = client.post(url, json={"recommendationIds": ids})

    assert result.status_code == 200
    assert len(result.json()["results"]) == 5
    album, text = telegram.call_args_list
    assert album.args[1] == "sendMediaGroup"
    assert len(json.loads(album.args[2]["media"])) == 5
    assert text.args[1] == "sendMessage"


def test_recommendation_download_reports_confirmed_ids_on_partial_failure(download_client):
    client, telegram = download_client
    session = recommendation_session(client, [1, 2, 3])
    with client.app.state.movie_repository.database.connect() as connection:
        connection.execute("UPDATE movies SET poster_url = NULL WHERE id = 3")
    telegram.side_effect = [
        {"ok": True, "result": [{"message_id": 10}, {"message_id": 11}]},
        TELEGRAM_REFUSAL,
        TELEGRAM_SUCCESS,
    ]
    url = f"/api/agents/movie-recommender/sessions/{session}/promote-many"

    failed = client.post(url, json={"recommendationIds": ["1", "2", "3"]})

    assert failed.status_code == 502
    assert failed.json()["detail"]["deliveredTmdbIds"] == [335984, 329865]
    assert client.post(url, json={"recommendationIds": ["3"]}).status_code == 200
    assert len(client.get(REQUESTS).json()) == 3


@pytest.mark.parametrize("size", [2, 3, 4, 5])
def test_album_has_one_numbered_poster_and_receipt_per_film(download_client, size):
    client, telegram = download_client
    tmdb_ids = [335984, 329865, 438631, 264660, 157336][:size]
    message_ids = list(range(101, 101 + size))
    telegram.side_effect = [
        {"ok": True, "result": [{"message_id": value} for value in message_ids]},
        {"ok": True, "result": {"message_id": 200}},
    ]

    response = client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": tmdb_ids})

    assert response.status_code == 201
    album, text = telegram.call_args_list
    assert album.args[1] == "sendMediaGroup"
    assert text.args[1] == "sendMessage"
    media = json.loads(album.args[2]["media"])
    assert len(media) == size
    for index, photo in enumerate(media, 1):
        assert photo["media"].startswith("https://image.tmdb.org/")
        assert f"<b>{index}. " in photo["caption"]
        assert f"[CL-{index:06d}]" in photo["caption"]
        assert f"/movie/{tmdb_ids[index - 1]}" in photo["caption"]
        assert f"[CL-{index:06d}]" in text.args[2]["text"]
        assert f"/movie/{tmdb_ids[index - 1]}" in text.args[2]["text"]
    assert [row["downloadRequest"]["telegramMessageId"] for row in response.json()] == message_ids


@pytest.mark.parametrize("posters", [1, 2])
def test_group_uses_text_for_missing_posters_and_preserves_response_order(
    download_client, posters
):
    client, telegram = download_client
    with client.app.state.movie_repository.database.connect() as connection:
        connection.execute("UPDATE movies SET poster_url = NULL WHERE id = 1")
        if posters == 1:
            connection.execute("UPDATE movies SET poster_url = NULL WHERE id = 3")
    photo_reply = TELEGRAM_SUCCESS if posters == 1 else {
        "ok": True, "result": [{"message_id": 101}, {"message_id": 101}],
    }
    telegram.side_effect = [photo_reply, {"ok": True, "result": {"message_id": 102}}]

    response = client.post(
        f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [335984, 329865, 438631]}
    )

    assert response.status_code == 201
    photo, text = telegram.call_args_list
    assert photo.args[1] == ("sendPhoto" if posters == 1 else "sendMediaGroup")
    assert text.args[1] == "sendMessage"
    assert "[CL-000001]" in text.args[2]["text"]
    assert ("[CL-000002]" in text.args[2]["text"]) == (posters == 2)
    expected = [102, 101, 102 if posters == 1 else 101]
    assert [row["downloadRequest"]["telegramMessageId"] for row in response.json()] == expected


def test_rejected_album_retries_posters_individually(download_client):
    client, telegram = download_client
    telegram.side_effect = [TELEGRAM_REFUSAL, TELEGRAM_SUCCESS, TELEGRAM_REFUSAL, TELEGRAM_SUCCESS]

    response = client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [335984, 329865]})

    assert response.status_code == 201
    assert [call.args[1] for call in telegram.call_args_list] == [
        "sendMediaGroup", "sendPhoto", "sendPhoto", "sendMessage",
    ]
    assert "[CL-000002]" in telegram.call_args.args[2]["text"]


def test_telegram_refusal_returns_502_and_preserves_existing_movie_state(download_client):
    client, telegram = download_client
    telegram.return_value = TELEGRAM_REFUSAL
    client.patch("/api/movies/4/user-data", json={"inWishlist": False}).raise_for_status()
    before = client.get("/api/movies/4").json()
    assert before["availability"] == "missing"

    response = client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [264660]})

    assert response.status_code == 502
    assert response.json() == {"detail": "Demo delivery refused"}
    assert client.get("/api/movies/4").json() == before
    assert client.get(REQUESTS).json() == []
    assert [call.args[1] for call in telegram.call_args_list] == ["sendPhoto", "sendMessage"]
    TMDBClient.from_environment.assert_not_called()


def test_existing_movie_request_works_without_tmdb(download_client):
    client, telegram = download_client
    TMDBClient.from_environment.side_effect = TMDBConfigurationError("No TMDB token")
    telegram.return_value = TELEGRAM_SUCCESS
    database = client.app.state.movie_repository.database
    before = snapshot(database)

    response = client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [335984]})

    assert response.status_code == 201, response.text
    assert response.json()[0]["downloadRequest"]["fileName"] == "Бегущий по лезвию 2049 - Blade Runner 2049 (2017) [CL-000001]"
    TMDBClient.from_environment.assert_not_called()
    after = snapshot(database)
    assert after[0] == {**before[0], "movie_download_requests": 1}
    assert tuple(row for row in after[1] if not row.startswith('INSERT INTO "movie_download_requests"')) == before[1]


@pytest.mark.parametrize("tmdb_ids, failure_at", [
    ([335984], 1), ([335984, 329865], 1), ([335984, 329865], 2),
])
def test_retry_saves_confirmed_receipts_without_resending(
    download_client, monkeypatch, caplog, tmdb_ids, failure_at,
):
    client, telegram = download_client
    repository = client.app.state.movie_repository
    create_request = repository.create_download_request

    def reply(_token, method, _payload):
        if method == "sendMediaGroup":
            return {"ok": True, "result": [{"message_id": 101}, {"message_id": 102}]}
        return TELEGRAM_SUCCESS

    def fail_then_save(**kwargs):
        if create_mock.call_count == failure_at:
            raise OperationalError("private fixture text")
        return create_request(**kwargs)

    telegram.side_effect = reply
    create_mock = Mock(side_effect=fail_then_save)
    monkeypatch.setattr(repository, "create_download_request", create_mock)
    payload = {"tmdbMovieIds": tmdb_ids, "preferPosters": True}

    failed = client.post(f"{REQUESTS}/by-tmdb", json=payload)

    assert failed.status_code == 503
    assert "Telegram подтвердил доставку" in failed.json()["detail"]
    assert "private fixture text" not in failed.text + caplog.text
    calls_after_delivery = telegram.call_count
    assert calls_after_delivery > 0
    assert len(client.get(REQUESTS).json()) == failure_at - 1

    retry = client.post(f"{REQUESTS}/by-tmdb", json=payload)

    assert retry.status_code == 201
    assert telegram.call_count == calls_after_delivery
    assert [item["movie"]["tmdbId"] for item in retry.json()] == tmdb_ids
    assert [item["downloadRequest"]["telegramMessageId"] for item in retry.json()] == [101, 102][:len(tmdb_ids)]
    assert len(client.get(REQUESTS).json()) == len(tmdb_ids)


def test_storage_failure_after_delivery_blocks_resend_after_restart(download_client, monkeypatch):
    client, telegram = download_client
    repository = client.app.state.movie_repository
    payload = {"tmdbMovieIds": [335984]}

    def confirm_delivery(*_args):
        assert repository.get_download_attempts([335984])[335984].local_movie_id == 1
        return TELEGRAM_SUCCESS

    telegram.side_effect = confirm_delivery
    monkeypatch.setattr(repository, "create_download_request", Mock(side_effect=OperationalError("failed write")))
    assert client.post(f"{REQUESTS}/by-tmdb", json=payload).status_code == 503

    with TestClient(create_app(repository.database.path)) as restarted:
        review = restarted.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [329865, 335984]})
        assert review.status_code == 409
        assert "Проверьте Telegram" in review.json()["detail"]["message"]
        [item] = review.json()["detail"]["reviewRequired"]
        assert item == {
            "tmdbMovieId": 335984, "cl": "CL-000001",
            "token": repository.get_download_attempts([335984])[335984].token,
        }
        assert restarted.get(REQUESTS).json() == []
    telegram.assert_called_once()
    assert list(repository.get_download_attempts([335984, 329865])) == [335984]


@pytest.mark.parametrize("decision, received_id, sends", [("found", None, 0), ("resend", 101, 1)])
def test_manual_review_is_single_use_and_scoped_to_the_attempt(download_client, decision, received_id, sends):
    client, telegram = download_client
    repository = client.app.state.movie_repository
    telegram.return_value = TELEGRAM_SUCCESS
    url = f"{REQUESTS}/335984/review"
    assert repository.begin_download_attempts({335984: 1, 329865: 2}) == ({}, {})
    token = repository.get_download_attempts([335984])[335984].token
    payload = {"token": token, "decision": decision}

    outcome = client.post(url, json=payload)

    assert outcome.status_code == 200, outcome.text
    assert outcome.json()["downloadRequest"]["telegramMessageId"] == received_id
    assert telegram.call_count == sends
    assert list(repository.get_download_attempts([335984, 329865])) == [329865]
    assert client.post(url, json=payload).status_code == 409

    with closing(repository.database.connect()) as connection, connection:
        connection.execute("UPDATE movie_download_requests SET status = 'cancelled' WHERE tmdb_movie_id = 335984")
    assert repository.begin_download_attempts({335984: 1}) == ({}, {})
    assert client.post(url, json=payload).status_code == 409
    assert telegram.call_count == sends


def test_failed_manual_confirmation_keeps_the_attempt(download_client):
    client, telegram = download_client
    repository = client.app.state.movie_repository
    repository.begin_download_attempts({335984: 1})
    attempt = repository.get_download_attempts([335984])[335984]
    with closing(repository.database.connect()) as connection:
        connection.executescript("""
            CREATE TRIGGER force_request_failure BEFORE INSERT ON movie_download_requests
            BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END;
        """)

    response = client.post(f"{REQUESTS}/335984/review", json={"token": attempt.token, "decision": "found"})

    assert response.status_code == 503
    assert repository.get_download_attempts([335984]) == {335984: attempt}
    telegram.assert_not_called()


def test_failed_attempt_registration_does_not_send(download_client, monkeypatch):
    client, telegram = download_client
    repository = client.app.state.movie_repository
    monkeypatch.setattr(repository, "begin_download_attempts", Mock(side_effect=OperationalError("failed write")))

    assert client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [335984]}).status_code == 503

    telegram.assert_not_called()
    assert repository.get_download_attempts([335984]) == {}


def test_uncertain_telegram_error_requires_verification(download_client):
    client, telegram = download_client
    telegram.side_effect = TelegramDeliveryError("unknown delivery")
    payload = {"tmdbMovieIds": [335984]}

    assert client.post(f"{REQUESTS}/by-tmdb", json=payload).status_code == 502
    assert client.post(f"{REQUESTS}/by-tmdb", json=payload).status_code == 409
    telegram.assert_called_once()


def test_claiming_group_is_atomic_across_repository_instances(download_client):
    client, _ = download_client
    repository = client.app.state.movie_repository
    other = MovieRepository(repository.database)
    claims = {335984: 1, 329865: 2}

    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda repo: repo.begin_download_attempts(claims), [repository, other]))

    current = other.get_download_attempts(list(claims))
    assert ({}, {}) in results and (current, {}) in results
    assert {tmdb_id: attempt.local_movie_id for tmdb_id, attempt in current.items()} == claims


def test_download_attempt_migration_preserves_requests_on_sqlite_copy(tmp_path, monkeypatch):
    old_migrations = tmp_path / "v17"
    old_migrations.mkdir()
    for migration in SQL_DIR.glob("*.sql"):
        if int(migration.name[:3]) <= 17:
            copyfile(migration, old_migrations / migration.name)
    source = MovieDatabase(tmp_path / "original.db")
    with monkeypatch.context() as context:
        context.setattr("app.database.SQL_DIR", old_migrations)
        source.initialize()
    source.seed(SEED)
    original = MovieRepository(source).create_download_request(
        tmdb_movie_id=335984, local_movie_id=1, title="Fixture", telegram_message_id=100,
    )
    with source.connect() as connection:
        connection.execute("INSERT INTO movie_download_attempts VALUES (329865, 2)")
    upgraded = MovieDatabase(tmp_path / "copy.db")
    with closing(connect(source.path)) as before, closing(connect(upgraded.path)) as after:
        before.backup(after)

    upgraded.initialize()
    upgraded.initialize()

    touched = MovieRepository(upgraded)
    assert touched.list_download_requests() == [original]
    migrated = touched.get_download_attempts([335984, 329865])
    assert list(migrated) == [329865]
    assert migrated[329865].local_movie_id == 2 and len(migrated[329865].token) == 32
    with closing(source.connect()) as before, closing(upgraded.connect()) as after:
        assert before.execute("SELECT MAX(version) FROM schema_migrations").fetchone()[0] == 17
        assert after.execute(
            "SELECT COUNT(*) FROM schema_migrations WHERE version IN (18, 19)"
        ).fetchone()[0] == 2
        assert before.execute("SELECT * FROM movie_genres ORDER BY movie_id, genre_id").fetchall() == (
            after.execute("SELECT * FROM movie_genres ORDER BY movie_id, genre_id").fetchall()
        )
        assert not after.execute("PRAGMA foreign_key_check").fetchall()
    [genre_backup] = tmp_path.glob("copy.db.pre-019-*.bak")
    with closing(connect(genre_backup)) as backup:
        assert backup.execute("SELECT MAX(version) FROM schema_migrations").fetchone()[0] == 18


@pytest.mark.parametrize("upstream_status, status, message", [
    (403, 502, "Проверьте ключ TMDB"),
    (404, 404, "Фильм не найден в TMDB"),
])
def test_download_distinguishes_tmdb_access_and_missing_movie(
    download_client, download_tmdb, upstream_status, status, message,
):
    client, telegram = download_client
    download_tmdb.get_movie_details.side_effect = TMDBAPIError("private fixture text", status_code=upstream_status)

    response = client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [758866]})

    assert response.status_code == status
    assert message in response.json()["detail"]
    assert "private fixture text" not in response.text
    telegram.assert_not_called()


def test_retry_after_telegram_refusal_reuses_new_movie_and_cl_id(download_client, download_tmdb):
    client, telegram = download_client
    telegram.side_effect = [TELEGRAM_REFUSAL, TELEGRAM_REFUSAL, TELEGRAM_SUCCESS]
    payload = {"tmdbMovieIds": [758866]}
    repository = client.app.state.movie_repository
    database = repository.database
    before = snapshot(database)

    assert client.post(f"{REQUESTS}/by-tmdb", json=payload).status_code == 502
    assert client.get(REQUESTS).json() == []
    reserved = repository.find_by_tmdb_id(758866, include_reserved=True)
    assert reserved["availability"] == "missing"
    assert reserved["title"] == "Сядь за руль моей машины"
    assert not reserved["in_library"] and not reserved["has_personal_marks"]
    assert client.get("/api/movies", params={"search": reserved["title"]}).json() == []
    assert client.get(f"/api/movies/{reserved['id']}").status_code == 404
    assert client.patch(f"/api/movies/{reserved['id']}/user-data", json={"watched": True}).status_code == 404
    after_refusal = snapshot(database)
    assert after_refusal[0] == {**before[0], "movies": before[0]["movies"] + 1}
    assert len(set(after_refusal[1]) - set(before[1])) == 1
    assert not set(before[1]) - set(after_refusal[1])
    assert download_tmdb.method_calls == [("get_movie_details", (758866,), {})]

    TMDBClient.from_environment.side_effect = TMDBConfigurationError("No TMDB token")
    with TestClient(create_app(database.path)) as restarted:
        response = restarted.post(f"{REQUESTS}/by-tmdb", json=payload)

    assert response.status_code == 201
    [result] = response.json()
    movie = result["movie"]
    assert movie["id"] == reserved["id"]
    assert movie["availability"] == "missing"
    assert movie["userData"]["inWishlist"] is False
    assert movie["userData"]["watched"] is False
    assert movie["inLibrary"] is False
    assert movie["credits"] == movie["genres"] == movie["sources"] == []
    [request] = client.get(REQUESTS).json()
    assert request["localMovieId"] == reserved["id"]
    assert request["telegramMessageId"] == 101
    first_photo, fallback, second_photo = telegram.call_args_list
    assert first_photo.args[2] == second_photo.args[2]
    assert request["fileName"] in fallback.args[2]["text"]
    assert request["fileName"] in second_photo.args[2]["caption"]
    assert "Страны:" not in second_photo.args[2]["caption"]
    assert "Длительность:" not in second_photo.args[2]["caption"]
    after_retry = snapshot(database)
    assert after_retry[0] == {**after_refusal[0], "movie_download_requests": 1}
    assert len(set(after_retry[1]) - set(after_refusal[1])) == 1
    TMDBClient.from_environment.assert_called_once()

    # The monitor may discover a copy while the ID is still reserved.
    with closing(database.connect()) as connection, connection:
        connection.execute("INSERT INTO movie_files (movie_id, status, observation, scan_root, file_path) "
                           "VALUES (?, 'available', 'copy', '/demo', ?)",
                           (reserved["id"], f"/demo/Arrival - Arrival (2016) [CL-{reserved['id']:06d}].mkv"))
    card, sources = MovieCardBuilder().build(FakeTMDB().get_movie_bundle(758866))
    draft = MovieDraftImportRequest(movie=card, sources=sources)
    imported = client.post("/api/movies/import", json=draft.model_dump(by_alias=True, mode="json"))
    assert imported.status_code == 201, imported.text
    assert imported.json()["id"] == reserved["id"]
    assert imported.json()["inLibrary"] and imported.json()["credits"]
    assert imported.json()["availability"] == "available"
    assert client.get(REQUESTS).json()[0]["fileName"] == request["fileName"]


def test_concurrent_reservations_get_same_cl(download_client):
    client, _ = download_client
    repository = client.app.state.movie_repository

    def reserve(_):
        return repository.reserve_download_movie(758866, "Фильм", "Movie", 2021, None)["id"]

    with ThreadPoolExecutor(2) as pool:
        assert len(set(pool.map(reserve, range(2)))) == 1
    assert repository.find_by_tmdb_id(758866) is None


@pytest.mark.parametrize("overrides", [{"id": 10}, {"release_date": None}])
def test_unusable_tmdb_identity_does_not_reserve_cl(download_client, download_tmdb, overrides):
    client, telegram = download_client
    database = client.app.state.movie_repository.database
    before = snapshot(database)
    details = FakeTMDB().get_movie_bundle(758866)["localized"]
    download_tmdb.get_movie_details.side_effect = None
    download_tmdb.get_movie_details.return_value = {**details, **overrides}

    response = client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [758866]})

    assert response.status_code == 502
    telegram.assert_not_called()
    assert snapshot(database) == before


def test_photo_refusal_falls_back_to_escaped_text(download_client):
    client, telegram = download_client
    telegram.side_effect = [TELEGRAM_REFUSAL, TELEGRAM_SUCCESS]
    database = client.app.state.movie_repository.database
    with database.connect() as connection:
        connection.execute(
            "UPDATE movies SET title = ?, imdb_rating = NULL, tmdb_rating = 0 WHERE id = 1",
            ("Название & <фильм>",),
        )

    response = client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [335984]})

    assert response.status_code == 201
    photo, fallback = telegram.call_args_list
    assert photo.args[1] == "sendPhoto"
    assert fallback.args[1] == "sendMessage"
    text = fallback.args[2]["text"]
    assert text == photo.args[2]["caption"]
    assert "Название &amp; &lt;фильм&gt; (2017)" in text
    assert "Blade Runner 2049" in text
    assert "IMDb: " not in text and "TMDB: " not in text
    assert "https://www.imdb.com/title/tt1856101/" in text


@pytest.mark.parametrize("has_poster", [True, False])
def test_long_single_request_uses_text_and_links_poster_when_available(
    download_client, has_poster
):
    client, telegram = download_client
    telegram.return_value = TELEGRAM_SUCCESS
    with client.app.state.movie_repository.database.connect() as connection:
        connection.execute(
            """UPDATE movies SET title = ?, original_title = ?, overview = ?,
               poster_url = CASE WHEN ? THEN poster_url END WHERE id = 1""",
            ("Я" * 300, "A" * 300, "Описание " * 300, has_poster),
        )

    response = client.post(f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [335984]})

    assert response.status_code == 201
    telegram.assert_called_once()
    assert telegram.call_args.args[1] == "sendMessage"
    text = telegram.call_args.args[2]["text"]
    assert "…\n\nИмя файла:" in text
    assert (">Постер</a>" in text) == has_poster


@pytest.mark.parametrize("second_reply", [TELEGRAM_SUCCESS, TELEGRAM_REFUSAL])
def test_group_splits_in_order_and_records_only_confirmed_deliveries(
    download_client, second_reply
):
    client, telegram = download_client
    telegram.side_effect = [{"ok": True, "result": {"message_id": 100}}, second_reply]
    with client.app.state.movie_repository.database.connect() as connection:
        connection.execute(
            "UPDATE movies SET title = ?, original_title = ?",
            ("🎬" * 300, "A" * 300),
        )
    tmdb_ids = [335984, 329865, 438631, 264660, 157336]

    response = client.post(
        f"{REQUESTS}/by-tmdb", json={"tmdbMovieIds": [*tmdb_ids, tmdb_ids[0]]}
    )

    first, second = [call.args[2]["text"] for call in telegram.call_args_list]
    assert "5 фильмов" in first and "5 фильмов" in second
    assert all((first + second).count(f"[CL-{index:06d}]") == 1 for index in range(1, 6))
    assert "<b>3. " in first and "<b>4. " in second
    saved = {item["tmdbMovieId"]: item["telegramMessageId"] for item in client.get(REQUESTS).json()}
    if second_reply["ok"]:
        assert response.status_code == 201
        assert [item["movie"]["tmdbId"] for item in response.json()] == tmdb_ids
        assert [saved[tmdb_id] for tmdb_id in tmdb_ids] == [100, 100, 100, 101, 101]
    else:
        assert response.status_code == 502
        assert "3 из 5" in response.json()["detail"]
        assert saved == dict.fromkeys(tmdb_ids[:3], 100)
