from contextlib import closing
from pathlib import Path
from threading import Event
from time import monotonic, sleep

from fastapi.testclient import TestClient
import pytest

from app.clients.gemini import GeminiClient
from app.clients.tmdb import TMDBAPIError, TMDBClient
from app.core.cancellation import OperationCancelled
from app.database import MovieDatabase, SQL_DIR
from app.main import create_app
from app.repositories.movies import MovieRepository
from app.services import media_sync
from app.services.media_scan import scan_media
from app.services.telegram_delivery import TelegramDeliveryError, build_movie_file_name
from tests.media_sync_demo import MEDIA_NAME, SYNC_ROUTE, loopback_only, prepare_case


def touch(root, relative):
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch()
    return path


def test_scan_recognizes_video_iso_and_optical_structures_as_copies(tmp_path):
    for relative in (
        "Фильм - Film (2020) [CL-000001].MKV", "Фильм - Film (2020) [CL-000001].iso", "notes.txt",
        "DVD/VIDEO_TS/VIDEO_TS.IFO", "DVD/VIDEO_TS/VTS_01_1.VOB",
        "Диск - Disc (2000) [CL-000002]/BDMV/index.bdmv", "Диск - Disc (2000) [CL-000002]/BDMV/STREAM/00001.m2ts",
        "Incomplete/BDMV/index.bdmv",
    ):
        touch(tmp_path, relative)

    result = scan_media(tmp_path)

    assert not result.errors
    assert {(copy.name, copy.kind, copy.status, copy.cl_id) for copy in result.copies} == {
        ("Фильм - Film (2020) [CL-000001].MKV", "video", "available", "CL-000001"),
        ("Фильм - Film (2020) [CL-000001].iso", "iso", "available", "CL-000001"),
        ("DVD", "dvd", "available", None),
        ("Диск - Disc (2000) [CL-000002]", "bluray", "available", "CL-000002"),
        ("Incomplete", "bluray", "unknown", None),
    }


def test_qb_suffix_marks_copy_as_downloading_until_next_scan(tmp_path):
    video = touch(tmp_path, "Film.mp4.!QB")
    iso = touch(tmp_path, "Disc.iso.!qb")
    touch(tmp_path, "DVD/VIDEO_TS/VIDEO_TS.IFO")
    dvd = touch(tmp_path, "DVD/VIDEO_TS/title.vob.!qb")
    touch(tmp_path, "BD/BDMV/index.bdmv")
    bd = touch(tmp_path, "BD/BDMV/STREAM/title.m2ts.!qb")
    touch(tmp_path, "Cover.jpg.!qb")

    assert [copy.status for copy in scan_media(tmp_path).copies] == ["downloading"] * 4
    for path in (video, iso, dvd, bd):
        path.rename(path.with_suffix(""))
    assert [copy.status for copy in scan_media(tmp_path).copies] == ["available"] * 4


def test_named_folder_tracks_arbitrary_partial_files_without_assuming_completion(tmp_path):
    name = "Париж, я люблю тебя - Paris, je t'aime (2006) [CL-000193]"
    folder = tmp_path / name
    partial = touch(folder, "any/depth/data.bin.!QB")
    copy, = scan_media(tmp_path).copies
    assert (copy.path, copy.kind, copy.status, copy.cl_id) == (
        str(folder.resolve()), "folder", "downloading", "CL-000193",
    )
    assert scan_media(tmp_path, excluded=(Path(name) / "any",)).copies == []
    partial.rename(partial.with_suffix(""))
    assert scan_media(tmp_path).copies == []


@pytest.mark.parametrize("subfolder", ["", "extras/arbitrary/disc"])
def test_named_folder_recognizes_unwrapped_dvd_at_any_depth(tmp_path, subfolder):
    folder = tmp_path / "Париж, я люблю тебя - Paris, je t'aime (2006) [CL-000193]"
    touch(folder / subfolder, "VIDEO_TS.IFO")
    stream = touch(folder / subfolder, "VTS_01_1.VOB.!qb")
    copy, = scan_media(tmp_path).copies
    assert (copy.path, copy.status) == (str(folder.resolve()), "downloading")
    stream.rename(stream.with_suffix(""))
    copy, = scan_media(tmp_path).copies
    assert (copy.path, copy.kind, copy.status, copy.cl_id) == (
        str(folder.resolve()), "dvd", "available", "CL-000193",
    )


def test_generated_name_round_trips_and_optical_folder_counts_once(tmp_path):
    name = build_movie_file_name(1234567, 'Фильм: /тест. ', '', 2017)
    assert name == "Фильм тест - Фильм тест (2017) [CL-1234567]"
    touch(tmp_path, f"{name}/VIDEO_TS/VIDEO_TS.IFO")
    touch(tmp_path, f"{name}/VIDEO_TS/title.vob")
    touch(tmp_path, f"{name}/extras/nested/file.bin.!qb")
    touch(tmp_path, f"{name}/extras/trailer.mp4")
    copy, = scan_media(tmp_path).copies
    assert (copy.name, copy.cl_id, copy.status) == (name, "CL-1234567", "downloading")
    for excluded in ("VIDEO_TS", "extras"):
        partial = scan_media(tmp_path, excluded=(Path(name) / excluded,))
        assert partial.errors
        assert [item.status for item in partial.copies] == ["unknown"]
    for movie_id, year in [(None, 2017), (1, None)]:
        with pytest.raises(TelegramDeliveryError):
            build_movie_file_name(movie_id, "Фильм", "", year)


def test_exclusions_skip_subtrees_by_full_path_and_report_unreadable_paths(tmp_path, monkeypatch):
    touch(tmp_path, "extras/deep/first.mp4")
    touch(tmp_path, "old/deep/second.mp4")
    touch(tmp_path, "other/extras/deep/third.mp4")
    inaccessible = touch(tmp_path, "unreadable/fourth.mp4").parent
    original_iterdir = Path.iterdir

    def iterdir(path):
        if path == inaccessible:
            raise PermissionError("access denied")
        return original_iterdir(path)

    monkeypatch.setattr(Path, "iterdir", iterdir)
    result = scan_media(tmp_path, excluded=(Path("extras"), tmp_path / "old"))

    assert [copy.name for copy in result.copies] == ["third.mp4"]
    assert result.errors == {str(inaccessible): "access denied"}
    assert str(tmp_path / "missing") in scan_media(tmp_path / "missing").errors


def test_sync_settings_and_main_action_refresh_catalog_without_ai_for_known_id(tmp_path):
    root = tmp_path / "films"
    film = touch(root, "Из машины - Ex Machina (2014) [CL-000004].mkv")
    touch(root, "Excluded/Unknown.mp4")
    seed = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"
    route = "/api/agents/movie-librarian-1/media-sync"

    with TestClient(create_app(tmp_path / "test.db", seed_path=seed)) as client:
        assert client.post(route).status_code == 409
        browser = client.get(f"{route}/folders", params={"path": str(root)})
        assert browser.json()["folders"] == [{"name": "Excluded", "path": str(root / "Excluded")}]
        assert browser.json()["parent"] == str(tmp_path)
        assert client.put(f"{route}/settings", json={"root": str(film)}).status_code == 422
        assert client.put(f"{route}/settings", json={"root": str(root), "excluded": [str(film)]}).status_code == 422
        saved = client.put(f"{route}/settings", json={"root": str(root), "excluded": ["Excluded"]})
        assert saved.status_code == 200, saved.text
        assert client.get(f"{route}/settings").json() == saved.json()
        started = client.post(f"{route}/jobs")
        assert started.status_code == 202
        job_path = f"{route}/jobs/{started.json()['job_id']}"
        deadline = monotonic() + 3
        job = client.get(job_path).json()
        while job["status"] in {"pending", "running"} and monotonic() < deadline:
            sleep(0.02)
            job = client.get(job_path).json()
        assert job["status"] == "completed", job
        assert job["result"]["matched"] == 1
        assert not job["result"]["pending"] and not job["result"]["errors"]
        assert job["result"]["summary"]["counts"] == {"available": 4, "downloading": 1}
        assert job["progress"] == {"phase": "done", "processed": 1, "limited": True}
        assert job["items"] == [{"name": film.name, "standard": True}]
        assert client.get(job_path, params={"after": 1}).json()["items"] == []
        assert client.get("/api/movies/4").json()["availability"] == "available"
        film.rename(film.with_suffix(".mkv.!qb"))
        client.post(route).raise_for_status()
        assert client.get("/api/movies/4").json()["availability"] == "downloading"
        assert client.put(f"{route}/settings", json={"root": ""}).json() == {"root": "", "excluded": []}
        assert client.post(route).status_code == 409
        assert film.with_suffix(".mkv.!qb").exists()


def wait_job(client, url):
    deadline = monotonic() + 5
    while monotonic() < deadline:
        job = client.get(url).json()
        if job["status"] not in {"pending", "running", "stopping"}:
            return job
        sleep(0.01)
    pytest.fail("Проверка не завершилась")


def sync_metadata_fixture(client, root):
    touch(root, "Из машины - Ex Machina (2014) [CL-000004].mkv")
    client.put(SYNC_ROUTE + "/settings", json={"root": str(root)}).raise_for_status()
    db = client.app.state.movie_repository.database
    with closing(db.connect()) as connection, connection:
        connection.execute("UPDATE movies SET overview = '' WHERE id = 4")
        connection.execute("DELETE FROM movie_genres WHERE movie_id = 4")
        connection.execute("DELETE FROM movie_credits WHERE movie_id = 4 AND credit_type = 'actor'")
    return db


def sync_metadata_bundle(tmdb_id=264660):
    localized = {
        "id": tmdb_id, "title": "Из машины", "original_title": "Ex Machina",
        "release_date": "2014-12-16", "overview": "Описание из TMDB.",
        "genres": [{"id": 878, "name": "фантастика"}],
        "credits": {"crew": [{"job": "Director", "name": "Не заменять"}],
                    "cast": [{"name": "Алисия Викандер", "order": 0}]},
    }
    return {"localized": localized, "english": {**localized, "genres": [{"id": 878, "name": "Science Fiction"}]}}


def sync_personal_rows(db):
    with closing(db.connect()) as connection:
        return [[tuple(row) for row in connection.execute(f"SELECT * FROM {table} ORDER BY rowid")]
                for table in ("movie_user_data", "movie_tags")]


def test_sync_enriches_only_missing_fields_and_skips_complete_card_on_repeat(tmp_path, monkeypatch):
    seed = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"
    calls = []

    class FakeTMDB:
        def get_movie_bundle(self, tmdb_id):
            calls.append(tmdb_id)
            # Another catalog writer fills the overview after the sync reads the candidate.
            with closing(db.connect()) as connection, connection:
                connection.execute("UPDATE movies SET overview = 'Другое сохранённое описание' WHERE id = 4")
            return sync_metadata_bundle(tmdb_id)

    monkeypatch.setattr(TMDBClient, "from_environment", FakeTMDB)
    with TestClient(create_app(tmp_path / "test.db", seed_path=seed)) as client:
        db = sync_metadata_fixture(client, tmp_path / "films")
        personal = sync_personal_rows(db)
        job = client.post(SYNC_ROUTE + "/jobs").json()
        finished = wait_job(client, f"{SYNC_ROUTE}/jobs/{job['job_id']}")
        assert finished["status"] == "completed"
        assert finished["result"]["summary"]["metadata"] == {
            "updated": 1, "incomplete": 0, "failed": 0, "deferred": 0,
        }
        current = client.app.state.movie_repository.get_movie(4)
        assert current["overview"] == "Другое сохранённое описание"
        assert current["availability"] == "available"
        assert [genre["tmdb_id"] for genre in current["genres"]] == [878]
        assert {credit["display_name"] for credit in current["credits"]} == {"Алисия Викандер", "Алекс Гарленд"}
        repeated = client.post(SYNC_ROUTE).json()
        assert "metadata" not in repeated["summary"]
        assert calls == [264660]
        assert sync_personal_rows(db) == personal


@pytest.mark.parametrize("mode", ["network", "identity"])
def test_sync_keeps_disk_status_and_personal_history_when_metadata_fails(tmp_path, monkeypatch, mode):
    class FakeTMDB:
        def get_movie_bundle(self, tmdb_id):
            if mode == "network":
                raise TMDBAPIError("network down")
            return sync_metadata_bundle(tmdb_id + 1)

    monkeypatch.setattr(TMDBClient, "from_environment", FakeTMDB)
    seed = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"
    with TestClient(create_app(tmp_path / "test.db", seed_path=seed)) as client:
        db = sync_metadata_fixture(client, tmp_path / "films")
        personal = sync_personal_rows(db)
        response = client.post(SYNC_ROUTE)
        assert response.status_code == 200
        assert response.json()["summary"]["metadata"]["failed"] == 1
        movie = client.app.state.movie_repository.get_movie(4)
        assert movie["availability"] == "available" and movie["overview"] == "" and movie["genres"] == []
        assert sync_personal_rows(db) == personal


def test_sync_reports_deferred_cards_when_tmdb_limit_is_reached(tmp_path, monkeypatch):
    from app.services import media_sync_metadata

    calls = []
    monkeypatch.setattr(media_sync_metadata, "MAX_METADATA_LOOKUPS", 1)

    class FakeTMDB:
        def get_movie_bundle(self, tmdb_id):
            calls.append(tmdb_id)
            return sync_metadata_bundle(tmdb_id)

    monkeypatch.setattr(TMDBClient, "from_environment", FakeTMDB)
    seed = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"
    with TestClient(create_app(tmp_path / "test.db", seed_path=seed)) as client:
        root = tmp_path / "films"
        db = sync_metadata_fixture(client, root)
        touch(root, "Интерстеллар - Interstellar (2014) [CL-000005].mkv")
        with closing(db.connect()) as connection, connection:
            connection.execute("UPDATE movies SET overview = '' WHERE id = 5")
        report = client.post(SYNC_ROUTE).json()
        assert report["summary"]["metadata"] == {
            "updated": 1, "incomplete": 0, "failed": 0, "deferred": 1,
        }
        assert calls == [264660]
        assert client.app.state.movie_repository.get_movie(5)["overview"] == ""


@pytest.mark.parametrize("phase", ["network", "write"])
def test_sync_cancel_preserves_disk_status_and_rolls_back_pending_card(tmp_path, monkeypatch, phase):
    event = Event()
    root = tmp_path / "films"
    seed = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"

    class FakeTMDB:
        def get_movie_bundle(self, tmdb_id):
            if phase == "network":
                event.set()
            return sync_metadata_bundle(tmdb_id)

    if phase == "write":
        upsert = MovieRepository._upsert_genre

        def interrupt(connection, genre):
            event.set()
            return upsert(connection, genre)

        monkeypatch.setattr(MovieRepository, "_upsert_genre", staticmethod(interrupt))
    with TestClient(create_app(tmp_path / "test.db", seed_path=seed)) as client:
        db = sync_metadata_fixture(client, root)
        personal = sync_personal_rows(db)
        movies = client.app.state.movie_repository
        progress = []
        with pytest.raises(OperationCancelled):
            media_sync.sync_media(
                movies, root, (), metadata_client=FakeTMDB, cancelled=event.is_set, progress=progress.append,
            )
        movie = movies.get_movie(4)
        assert [update["phase"] for update in progress if isinstance(update, dict) and "phase" in update][-1] == "metadata"
        assert movie["availability"] == "available"
        assert movie["overview"] == "" and movie["genres"] == []
        assert {credit["credit_type"] for credit in movie["credits"]} == {"director"}
        assert sync_personal_rows(db) == personal


@loopback_only()
def test_multidisc_dvd_counts_once_under_parent_cl(tmp_path):
    root = tmp_path / "films"
    title = "Леопард - Il gattopardo (1963) [CL-000182]"
    for number in (1, 2, 3):
        folder = f"{title}/Disc {number}/VIDEO_TS"
        touch(root, f"{folder}/VIDEO_TS.IFO")
        touch(root, f"{folder}/VTS_01_1.VOB")
    partial = root / title / "Disc 3" / "VIDEO_TS" / "VTS_01_1.VOB"
    partial = partial.rename(partial.with_suffix(".VOB.!qB"))
    db = MovieDatabase(tmp_path / "multidisc.db")
    db.initialize()
    with closing(db.connect()) as connection, connection:
        connection.execute(
            "INSERT INTO movies (id, title, original_title, release_year) VALUES (182, 'Леопард', 'Il gattopardo', 1963)"
        )

    with TestClient(create_app(db.path)) as client:
        client.put(f"{SYNC_ROUTE}/settings", json={"root": str(root)}).raise_for_status()
        for status in ("downloading", "available"):
            started = client.post(f"{SYNC_ROUTE}/jobs")
            assert started.status_code == 202, started.text
            job = wait_job(client, f"{SYNC_ROUTE}/jobs/{started.json()['job_id']}")
            assert job["status"] == "completed", job
            assert job["items"] == [{"name": title, "standard": True}]
            assert job["result"]["matched"] == 1
            assert job["result"]["summary"]["counts"] == {
                "available": int(status == "available"), "downloading": int(status == "downloading"),
            }
            assert not job["result"]["summary"]["uncatalogued"]
            movies = client.get("/api/movies", params={"availability": status})
            movies.raise_for_status()
            assert [(movie["id"], movie["availability"], movie["inLibrary"]) for movie in movies.json()] == [
                (182, status, False)
            ]
            with closing(db.connect()) as connection:
                rows = connection.execute("SELECT movie_id, file_path, file_format, status FROM movie_files")
                assert [tuple(row) for row in rows] == [(182, str((root / title).resolve()), "dvd", status)]
            if status == "downloading":
                partial.rename(partial.with_suffix(""))

        excluded = root / title / "Disc 3"
        client.put(f"{SYNC_ROUTE}/settings", json={"root": str(root), "excluded": [str(excluded)]}).raise_for_status()
        started = client.post(f"{SYNC_ROUTE}/jobs")
        job = wait_job(client, f"{SYNC_ROUTE}/jobs/{started.json()['job_id']}")
        assert job["status"] == "failed" and str(excluded) in job["error"]
        assert job["result"] is None
        with closing(db.connect()) as connection:
            assert [tuple(row) for row in connection.execute("SELECT movie_id, status FROM movie_files")] == [
                (182, "available")
            ]


@pytest.mark.parametrize(("scope", "owners", "personal_ids"), [
    ("personal", [1], [179]), ("shared", [None], []), ("reserved", [], []),
])
@loopback_only()
def test_partial_copy_across_library_scopes(tmp_path, scope, owners, personal_ids):
    db = prepare_case(tmp_path, scope)
    root = tmp_path / "media"
    scan = scan_media(root)
    assert not scan.errors and not scan.skipped_links
    copy, = scan.copies
    assert (copy.path, copy.kind, copy.cl_id, copy.status) == (
        str(root / MEDIA_NAME), "video", "CL-000179", "downloading",
    )
    with TestClient(create_app(db.path)) as client:
        started = client.post(f"{SYNC_ROUTE}/jobs")
        assert started.status_code == 202
        job = wait_job(client, f"{SYNC_ROUTE}/jobs/{started.json()['job_id']}")
        assert job["status"] == "completed"
        assert job["result"] == {
            "matched": 1, "pending": [], "errors": {},
            "summary": {"counts": {"available": 0, "downloading": 1},
                        "limited": False, "uncatalogued": []},
        }
        with closing(db.connect()) as connection:
            assert [tuple(row) for row in connection.execute(
                "SELECT movie_id, file_path, observation, status FROM movie_files"
            )] == [(179, str(root / MEDIA_NAME), "copy", "downloading")]
            assert [row[0] for row in connection.execute(
                "SELECT library_owner_id FROM movie_user_data WHERE movie_id = 179"
            )] == owners
        response = client.get("/api/movies", params={"personalLibrary": "true", "availability": "downloading"})
        response.raise_for_status()
        assert [movie["id"] for movie in response.json()] == personal_ids
        response = client.get("/api/movies", params={"availability": "downloading"})
        response.raise_for_status()
        assert [(movie["id"], movie["inLibrary"]) for movie in response.json()] == [(179, scope == "personal")]
        if scope != "reserved":
            card = client.get("/api/movies/179")
            card.raise_for_status()
            assert card.json()["availability"] == "downloading"


@loopback_only()
def test_ready_copies_of_reserved_movies_are_visible_on_disk(tmp_path):
    db = prepare_case(tmp_path, "reserved")
    root = tmp_path / "media"
    partial = root / MEDIA_NAME
    partial.rename(partial.with_suffix(""))
    touch(root, "Колдовской апрель - Enchanted April (1991) [CL-000177].mkv")
    with closing(db.connect()) as connection, connection:
        connection.execute(
            """INSERT INTO movies (id, title, original_title, release_year)
               VALUES (177, 'Колдовской апрель', 'Enchanted April', 1991)"""
        )
    with TestClient(create_app(db.path)) as client:
        started = client.post(f"{SYNC_ROUTE}/jobs")
        assert started.status_code == 202
        result = wait_job(client, f"{SYNC_ROUTE}/jobs/{started.json()['job_id']}")
        assert result["status"] == "completed"
        assert result["result"]["summary"]["counts"] == {"available": 2, "downloading": 0}
        ready = client.get("/api/movies", params={"availability": "available"})
        ready.raise_for_status()
        assert {(movie["id"], movie["inLibrary"]) for movie in ready.json()} == {(177, False), (179, False)}
        assert client.get("/api/movies", params={"personalLibrary": True}).json() == []
        assert client.get("/api/movies").json() == []
        with closing(db.connect()) as connection:
            assert connection.execute("SELECT COUNT(*) FROM movie_user_data").fetchone()[0] == 0

        assert client.patch("/api/movies/179/user-data", json={"watched": False}).status_code == 404
        with closing(db.connect()) as connection, connection:
            connection.execute("INSERT INTO movie_user_data (movie_id) VALUES (177)")

        for movie_id in (177, 179):
            path = f"/api/movies/{movie_id}/user-data"
            for _ in range(2):
                watched = client.patch(path, json={"watched": True})
                assert watched.status_code == 200
                assert watched.json()["id"] == movie_id
                assert watched.json()["availability"] == "available"
                assert watched.json()["inLibrary"] is True
                assert watched.json()["userData"]["watched"] is True

        library = client.get("/api/movies", params={"personalLibrary": True})
        assert {movie["id"] for movie in library.json()} == {177, 179}
        with closing(db.connect()) as connection:
            assert connection.execute("SELECT COUNT(*) FROM movie_user_data").fetchone()[0] == 2


@pytest.mark.parametrize("phase,expected", [("discovery", "cancelled"), ("saving", "cancelled"), ("done", "completed")])
def test_manual_sync_stop_races_and_restart(tmp_path, monkeypatch, phase, expected):
    from app.api.routes import movie_librarian as routes

    root = tmp_path / "films"
    touch(root, "Из машины - Ex Machina (2014) [CL-000004].mkv")
    entered, release = Event(), Event()
    calls = []
    original = routes.sync_media

    def controlled(*args, progress, **kwargs):
        calls.append(True)

        def notify(update):
            progress(update)
            if isinstance(update, dict) and (update.get("phase") == phase or
                                             (phase == "discovery" and "item" in update)):
                entered.set()
                assert release.wait(5)

        return original(*args, progress=notify, **kwargs)

    monkeypatch.setattr(routes, "sync_media", controlled)
    seed = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"
    route = "/api/agents/movie-librarian-1/media-sync"
    with TestClient(create_app(tmp_path / "test.db", seed_path=seed)) as client:
        assert client.post(route + "/jobs").status_code == 409
        client.put(route + "/settings", json={"root": str(root)}).raise_for_status()
        client.get(route + "/settings").raise_for_status()
        assert calls == []
        url = route + "/jobs/" + client.post(route + "/jobs").json()["job_id"]
        try:
            assert entered.wait(5)
            assert client.get(route + "/jobs/active").json()["job_id"] == url.rsplit("/", 1)[1]
            assert client.post(route + "/jobs").status_code == 409
            assert client.post(route).status_code == 409
            assert client.put(route + "/settings", json={"root": ""}).status_code == 409
            assert client.post(url + "/cancel").json()["status"] == "stopping"
        finally:
            release.set()
        assert wait_job(client, url)["status"] == expected
        assert client.get(route + "/jobs/active").json() is None
        assert client.post(url + "/cancel").json()["status"] == expected
        assert client.get("/api/movies/4").json()["availability"] == ("missing" if expected == "cancelled" else "available")
        second = client.post(route + "/jobs")
        assert wait_job(client, route + "/jobs/" + second.json()["job_id"])["status"] == "completed"
        root.rename(tmp_path / "offline")
        third = client.post(route + "/jobs")
        failed = wait_job(client, route + "/jobs/" + third.json()["job_id"])
        assert failed["status"] == "failed" and failed["result"] is None
        assert client.get("/api/movies/4").json()["availability"] == "available"


def test_cancel_during_sql_write_rolls_back(tmp_path, monkeypatch):
    db = MovieDatabase(tmp_path / "movies.db")
    db.initialize()
    db.seed(Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql")
    movies = MovieRepository(db)
    root = tmp_path / "films"
    copy = touch(root, "Из машины - Ex Machina (2014) [CL-000004].mkv.!qb")
    media_sync.sync_media(movies, root, ())
    copy.rename(copy.with_suffix(""))
    connect = db.connect
    cancelled = Event()

    def traced_connect():
        connection = connect()
        def trace(statement):
            if statement.startswith("INSERT INTO movie_files"):
                cancelled.set()
        connection.set_trace_callback(trace)
        return connection

    monkeypatch.setattr(db, "connect", traced_connect)
    with pytest.raises(OperationCancelled):
        media_sync.sync_media(movies, root, (), cancelled=cancelled.is_set)
    assert movies.get_movie(4)["availability"] == "downloading"
    with connect() as connection:
        assert connection.execute("SELECT file_path FROM movie_files WHERE scan_root = ?", (str(root),)).fetchone()[0] == str(copy)


def test_progress_delivers_discovered_names_in_pages(tmp_path):
    root = tmp_path / "films"
    for i in range(203):
        touch(root, f"Demo {i}.mkv")
    route = "/api/agents/movie-librarian-1/media-sync"
    with TestClient(create_app(tmp_path / "test.db")) as client:
        client.put(route + "/settings", json={"root": str(root)}).raise_for_status()
        url = route + "/jobs/" + client.post(route + "/jobs").json()["job_id"]
        assert wait_job(client, url)["status"] == "completed"
        first = client.get(url, params={"after": 0}).json()
        last = client.get(url, params={"after": 200}).json()
        assert len(first["items"]) == 200 and first["result"] is None
        names = first["items"] + last["items"]
        assert len({item["name"] for item in names}) == first["discovered"] == 203
        assert all(not item["standard"] for item in names)
        assert len(last["result"]["pending"]) == 203


def test_summary_matches_media_catalog_and_counts_uncatalogued_copies(tmp_path):
    root = tmp_path / "media"
    touch(root, "Экземпляр - Copy (2020) [CL-000004].mkv")
    touch(root, "sub/Экземпляр - Copy (2020) [CL-000004].iso")
    touch(root, "Экземпляр - Copy (2020) [CL-000002].mkv.!qb")
    lost = touch(root, "Экземпляр - Copy (2020) [CL-000003].mkv.!qb")
    touch(root, "old/Old.mkv")
    unknown = touch(root, "sub/Фильм - Film (2020) [CL-999999].mkv")
    seed = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"
    route = "/api/agents/movie-librarian-1/media-sync"
    with TestClient(create_app(tmp_path / "test.db", seed_path=seed)) as client:
        with client.app.state.movie_repository.database.connect() as connection:
            connection.execute("DELETE FROM movie_files")
            connection.execute("UPDATE movie_user_data SET library_owner_id = NULL WHERE movie_id = 4")
        client.put(route + "/settings", json={"root": str(root)}).raise_for_status()
        client.post(route).raise_for_status()
        lost.unlink()
        touch(root, "Экземпляр - Copy (2020) [CL-000001].mkv")
        result = client.post(route).json()
        assert result["matched"] == 4
        assert result["summary"]["counts"] == {"available": 2, "downloading": 1}
        for status, ids in {"available": {1, 4}, "downloading": {2}}.items():
            films = client.get("/api/movies", params={"availability": status}).json()
            assert {movie["id"] for movie in films} == ids
        assert client.get("/api/movies/3").json()["availability"] == "interrupted"
        assert result["summary"]["uncatalogued"] == [
            {"name": unknown.name, "path": f"sub/{unknown.name}", "reason": "unknown_id"},
            {"name": "Old.mkv", "path": "old/Old.mkv", "reason": "invalid_name"},
        ]


def test_ready_copy_replaces_pathless_download_status(tmp_path):
    root = tmp_path / "films"
    film = touch(root, "Из машины - Ex Machina (2014) [CL-000004].mkv")
    unknown = touch(root, "Unknown film.mkv")
    seed = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"

    with TestClient(create_app(tmp_path / "test.db", seed_path=seed)) as client:
        movies = client.app.state.movie_repository
        with movies.database.connect() as connection:
            connection.execute("UPDATE movie_files SET status = 'downloading' WHERE movie_id = 4")
        media_sync.sync_media(movies, root, ())
        assert movies.get_movie(4)["availability"] == "available"
        film.unlink()
        unknown.unlink()
        media_sync.sync_media(movies, root, ())
        assert movies.get_movie(4)["availability"] == "missing"


def test_only_canonical_catalog_ids_match(tmp_path):
    root = tmp_path / "films"
    names = ["CL-000004_Ex_Machina.mkv", "Ex Machina (2014).mkv",
             "Фильм - Film (2020) [CL-999999].iso",
             "Из машины - Ex Machina (2014) [CL-000004]/other.mp4"]
    for name in names:
        touch(root, name)
    seed = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"
    with TestClient(create_app(tmp_path / "test.db", seed_path=seed)) as client:
        movies = client.app.state.movie_repository
        for _ in range(2):
            result = media_sync.sync_media(movies, root, ())
            assert result["matched"] == 0
            assert len(result["pending"]) == len(names)
            assert any("Идентификатор не найден в каталоге" in item for item in result["pending"])


def test_physical_status_transitions_persist_across_scans_and_restart(tmp_path):
    root = tmp_path / "films"
    other = tmp_path / "other"
    other.mkdir()
    name = "Из машины - Ex Machina (2014) [CL-000004]"
    db = MovieDatabase(tmp_path / "movies.db")
    db.initialize()
    db.seed(Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql")
    movies = MovieRepository(db)

    def check(expected, folder=root, excluded=()):
        result = media_sync.sync_media(movies, folder, excluded)
        assert not result["errors"]
        assert movies.get_movie(4)["availability"] == expected
        assert 4 in {m["id"] for m in movies.list_movies(availability=expected)}

    video = touch(root, name + ".mp4")
    partial = touch(root, "sub/" + name + ".mkv.!qb")
    disc = touch(root, name + "/BDMV/STREAM/file.m2ts.!qb")
    check("available")
    video.unlink()
    check("downloading")
    disc.unlink()
    check("downloading")
    partial.unlink()
    check("downloading", excluded=(Path("sub"),))
    check("downloading", folder=other)
    assert media_sync.sync_media(movies, tmp_path / "unreadable", ())["errors"]
    assert movies.get_movie(4)["availability"] == "downloading"
    movies = MovieRepository(MovieDatabase(db.path))
    check("interrupted")
    check("interrupted")
    touch(root, name + ".iso")
    check("available")
    (root / (name + ".iso")).unlink()
    check("missing")
    disc.touch()
    check("downloading")
    check("downloading", excluded=(Path(name) / "unused",))
    with db.connect() as connection:
        assert connection.execute("SELECT count(*) FROM movie_files WHERE movie_id = 4 AND observation = 'copy'").fetchone()[0] == 1
    disc.unlink()
    check("interrupted")
    with TestClient(create_app(db.path)) as client:
        result = client.get("/api/movies", params={"availability": "interrupted"})
        assert result.status_code == 200
        assert [m["id"] for m in result.json()] == [4]


def test_upgrade_keeps_only_confirmed_physical_evidence_and_backs_up(tmp_path):
    db = MovieDatabase(tmp_path / "catalog.db")
    root = tmp_path / "media"
    root.mkdir()
    with db.connect() as connection:
        for script in sorted(SQL_DIR.glob("*.sql")):
            if int(script.name[:3]) < 16:
                connection.executescript(script.read_text(encoding="utf-8"))
        for movie_id, name in enumerate(
            (None, "CL-000002_old.mkv.!qb", "Фильм - Film (2020) [CL-000003].mkv.!qb"), 1
        ):
            connection.execute("INSERT INTO movies(id,title,original_title,release_year) VALUES (?, 'Фильм','Film',2020)",
                               (movie_id,))
            connection.execute("INSERT INTO movie_user_data(movie_id, comment) VALUES (?, 'сохранить')", (movie_id,))
            connection.execute("INSERT INTO movie_files(movie_id,file_path,file_format,scan_root,status) "
                               "VALUES (?, ?, 'video', ?, 'downloading')",
                               (movie_id, str(root / name) if name else None, str(root) if name else None))
    db.initialize()
    db.initialize()
    backup, = tmp_path.glob("catalog.db.pre-016-*.bak")
    with MovieDatabase(backup).connect() as connection:
        assert connection.execute("SELECT MAX(version) FROM schema_migrations").fetchone()[0] == 15
        assert connection.execute("SELECT count(*) FROM movie_files").fetchone()[0] == 3
    movies = MovieRepository(db)
    assert [movies.get_movie(i)["availability"] for i in (1, 2, 3)] == ["missing", "missing", "downloading"]
    media_sync.sync_media(movies, root, ())
    assert [movies.get_movie(i)["availability"] for i in (1, 2, 3)] == ["missing", "missing", "interrupted"]
    assert movies.get_movie(3)["user_data"]["comment"] == "сохранить"


@pytest.mark.parametrize(
    "folder, components, unfinished",
    [
        ("VIDEO_TS", ("VIDEO_TS.IFO", "title.vob"), ("deep/one.vob.!qb", "two.vob.!qb")),
        ("BDMV", ("index.bdmv", "STREAM/title.m2ts"), ("STREAM/deep/one.m2ts.!qb", "STREAM/two.m2ts.!qb")),
    ],
)
def test_optical_sync_is_repeatable_and_preserves_history(tmp_path, monkeypatch, folder, components, unfinished):
    root = tmp_path / "films"
    name = "Из машины - Ex Machina (2014) [CL-000004]"
    structure = root / name / folder
    for relative in (*components, *unfinished):
        touch(structure, relative).write_bytes(relative.encode())
    seed = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"
    route = "/api/agents/movie-librarian-1/media-sync"

    def unexpected_call():
        pytest.fail("Синхронизация вызвала внешний API")

    monkeypatch.setattr(TMDBClient, "from_environment", unexpected_call)
    monkeypatch.setattr(GeminiClient, "from_environment", unexpected_call)
    with TestClient(create_app(tmp_path / "test.db", seed_path=seed)) as client:
        db = client.app.state.movie_repository.database
        with closing(db.connect()) as connection, connection:
            connection.execute("UPDATE movie_user_data SET comment = 'сохранить' WHERE movie_id = 4")
            connection.execute("INSERT INTO movie_download_requests(tmdb_movie_id, local_movie_id, title) "
                               "VALUES (264660, 4, 'Ex Machina')")
        client.put(route + "/settings", json={"root": str(root)}).raise_for_status()

        def history():
            with closing(db.connect()) as connection:
                return [line for line in connection.iterdump() if not line.startswith('INSERT INTO "movie_files"')]

        before = history()
        for status in ("downloading", "interrupted", "available", "missing"):
            if status == "interrupted":
                for relative in unfinished:
                    partial = structure / relative
                    partial.rename(partial.with_suffix(""))
                (structure / components[0]).unlink()
            elif status == "available":
                touch(structure, components[0]).write_bytes(components[0].encode())
            elif status == "missing":
                (structure / components[0]).unlink()
            disk_files = {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}
            for _ in range(2):
                url = route + "/jobs/" + client.post(route + "/jobs").json()["job_id"]
                job = wait_job(client, url)
                assert job["status"] == "completed", job
                assert job["items"] == [{"name": name, "standard": True}]
                assert client.get("/api/movies/4").json()["availability"] == status
                assert history() == before
                with closing(db.connect()) as connection:
                    count = connection.execute(
                        "SELECT COUNT(*) FROM movie_files WHERE movie_id = 4 AND observation = 'copy'"
                    ).fetchone()[0]
                    assert count == int(status in {"available", "downloading"})
            assert {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()} == disk_files
