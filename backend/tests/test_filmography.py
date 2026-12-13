from collections import Counter
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import closing
from threading import Event
from urllib.parse import parse_qs, urlsplit
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app.clients.tmdb import TMDBAPIError, TMDBClient
from app.database import MovieDatabase
from app.main import create_app
from app.repositories.people import PeopleRepository
from app.schemas.movies import MovieDraftImportRequest
from app.services import filmography
from app.services.filmography import FilmographyService
from app.services.movie_card_builder import MovieCardBuilder
from tests.test_movie_librarian import FakeTMDB
from tests.test_people_sync import FakeTMDB as PeopleTMDB


def snapshot(database):
    with closing(database.connect()) as connection:
        tables = connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
        ).fetchall()
        counts = {
            row["name"]: connection.execute(f'SELECT count(*) FROM "{row["name"]}"').fetchone()[0]
            for row in tables
        }
        content = tuple(connection.iterdump())
    files = {
        path.relative_to(database.path.parent).as_posix(): path.stat().st_size
        for path in database.path.parent.rglob("*")
        if path.is_file()
    }
    return counts, content, files


def upstream_work(media_type, tmdb_id):
    names = (
        {"title": f"Movie {tmdb_id}", "release_date": "2020-01-01"}
        if media_type == "movie"
        else {"name": f"TV {tmdb_id}", "first_air_date": "2021-01-01"}
    )
    return {
        **names, "id": tmdb_id, "media_type": media_type, "vote_average": 0,
        "vote_count": 1 if media_type == "movie" else 0, "poster_path": "/poster.jpg",
        "overview": "Short description", "genres": [{"id": 18, "name": "Драма"}],
        "runtime": 90, "seasons": [{"id": 123}], "credits": {"cast": [{"id": 42}]},
    }


@pytest.mark.parametrize(
    ("overview", "translations", "expected"),
    [
        (" Русский текст ", [("ru", "Перевод")], "Русский текст"),
        ("", [("en", "English"), ("ru", "Русский перевод")], "Русский перевод"),
        (" ", [("fr", "Français"), ("en", "English")], "English"),
        (None, [("de", "Deutsch"), ("fr", "Français")], "Français"),
        ("", [("fr", " "), ("de", "Deutsch")], "Deutsch"),
        ("", [("fr", None), ("en", " ")], None),
        (None, None, None),
    ],
)
def test_movie_work_selects_one_overview_in_one_tmdb_request(
    monkeypatch, overview, translations, expected,
):
    movie = upstream_work("movie", 347355)
    movie.update(overview=overview, original_language="fr")
    if translations is not None:
        movie["translations"] = {"translations": [
            {"iso_639_1": language, "data": {"overview": text}}
            for language, text in translations
        ]}
    transport = Mock(return_value=movie)
    tmdb = TMDBClient("fixture-token", transport=transport)
    monkeypatch.setattr(TMDBClient, "from_environment", lambda: tmdb)
    repository = Mock(spec=PeopleRepository)
    service = FilmographyService(repository)

    work = service.get_work("movie", 347355)
    assert work["overview"] == expected
    assert "translations" not in work
    assert service.get_work("movie", 347355) == work
    assert transport.call_count == 1
    request = urlsplit(transport.call_args.args[0])
    assert request.path == "/3/movie/347355"
    assert parse_qs(request.query) == {
        "language": ["ru-RU"], "append_to_response": ["translations"],
    }
    assert not repository.mock_calls


def test_reference_views_do_not_write_to_sqlite(tmp_path, monkeypatch):
    database = MovieDatabase(tmp_path / "reference.db")
    database.initialize()
    with closing(database.connect()) as connection, connection:
        connection.executemany(
            """
            INSERT INTO people (id, tmdb_id, name, display_name, last_refreshed_at, next_refresh_at)
            VALUES (?, ?, 'Person', 'Person', CURRENT_TIMESTAMP, '2099-01-01')
            """,
            [(person, person) for person in range(1, 21)],
        )
        connection.execute(
            "INSERT INTO movies (id, tmdb_id, title, original_title, release_year) "
            "VALUES (1, 10, 'Local movie', 'Local movie', 2020)"
        )
        connection.execute("INSERT INTO movie_user_data (movie_id, library_owner_id) VALUES (1, 1)")

    calls = Counter()

    def transport(url, _headers, _timeout):
        parts = urlsplit(url)
        _, _, media_type, tmdb_id, *extra = parts.path.split("/")
        canonical = media_type == "genre" and parse_qs(parts.query) == {"language": ["en-US"]}
        calls[parts.path + ("?language=en-US" if canonical else "")] += 1
        if canonical:
            specific = {"id": 878, "name": "Science Fiction"} if tmdb_id == "movie" else {"id": 10765, "name": "Sci-Fi & Fantasy"}
            return {"genres": [{"id": 18, "name": "Drama"}, {"id": 99, "name": "Documentary"}, specific]}
        expected_query = {"language": ["ru-RU"]}
        if media_type == "movie":
            expected_query["append_to_response"] = ["translations"]
        assert parse_qs(parts.query) == expected_query
        if media_type == "genre":
            assert tmdb_id in ("movie", "tv") and extra == ["list"]
            specific = {"id": 878, "name": "Фантастика"} if tmdb_id == "movie" else {
                "id": 10765, "name": "НФ и фэнтези"
            }
            return {"genres": [{"id": 18, "name": "Драма"}, {"id": 99, "name": "Документальный"}, specific]}
        tmdb_id = int(tmdb_id)
        if media_type == "person":
            assert extra == ["combined_credits"]
            def credit(kind, number):
                work = upstream_work(kind, number)
                del work["genres"]
                work["genre_ids"] = [18, 99] if kind == "tv" else [18]
                return work
            return {
                "cast": [
                    credit(kind, number)
                    for kind, number in (("movie", tmdb_id * 10), ("tv", tmdb_id * 10))
                ],
                "crew": [credit("movie", tmdb_id * 10 + offset) for offset in range(1, 4)],
            }
        assert media_type in ("movie", "tv") and not extra
        return upstream_work(media_type, tmdb_id)

    tmdb = TMDBClient("fixture-token", transport=transport)
    monkeypatch.setattr(TMDBClient, "from_environment", lambda: tmdb)
    statements = []
    original_connect = MovieDatabase.connect

    def traced_connect(self):
        connection = original_connect(self)
        connection.set_trace_callback(statements.append)
        return connection

    monkeypatch.setattr(MovieDatabase, "connect", traced_connect)
    before = snapshot(database)
    with TestClient(create_app(database.path)) as client:
        statements.clear()
        dictionary = client.get("/api/movies/tmdb-genres")
        assert dictionary.status_code == 200
        assert [genre["id"] for genre in dictionary.json()["movie"]] == [18, 99, 878]
        assert [genre["id"] for genre in dictionary.json()["tv"]] == [18, 99, 10765]
        assert dictionary.json()["movie"][2]["canonicalName"] == "Science Fiction"
        assert dictionary.json()["tv"][2]["canonicalName"] == "Sci-Fi & Fantasy"
        keys = set()
        for person_id in range(1, 21):
            response = client.get(f"/api/people/{person_id}")
            assert response.status_code == 200
            items = response.json()["filmography"]
            assert len(items) == 5
            if person_id == 1:
                movie, tv = sorted(
                    (item for item in items if item["tmdbMovieId"] == 10),
                    key=lambda item: item["mediaType"],
                )
                assert (movie["localMovieId"], movie["inLibrary"], movie["voteAverage"]) == (1, True, 0)
                assert (tv["localMovieId"], tv["inLibrary"], tv["voteAverage"]) == (None, False, None)
                assert movie["genres"] == ["Драма"] and not movie["documentary"]
                assert tv["genres"] == ["Драма", "Документальный"] and tv["documentary"]
                assert movie["genreDetails"] == [{"name": "Драма", "tmdbId": 18}]
                assert [genre["tmdbId"] for genre in tv["genreDetails"]] == [18, 99]
            assert client.get(f"/api/people/{person_id}").json() == response.json()
            for item in items:
                key = (item["mediaType"], item["tmdbMovieId"])
                keys.add(key)
                url = f"/api/people/filmography/{key[0]}/{key[1]}"
                response = client.get(url)
                assert response.status_code == 200
                work = response.json()
                assert set(work) == {
                    "mediaType", "tmdbMovieId", "title", "originalTitle", "releaseYear",
                    "posterUrl", "voteAverage", "overview", "genres", "genreDetails",
                }
                assert work["genres"] == ["Драма"]
                assert work["genreDetails"] == [{"name": "Драма", "tmdbId": 18}]
                assert client.get(url).json() == work

        assert len(keys) == 100
        assert client.get("/api/movies/tmdb-genres").json() == dictionary.json()
        assert len(calls) == 124 and set(calls.values()) == {1}
        assert statements and all(sql.lstrip().startswith("SELECT") for sql in statements)
        assert snapshot(database) == before

    with TestClient(create_app(database.path)) as client:
        statements.clear()
        assert client.get("/api/people/1").status_code == 200
        assert client.get("/api/people/filmography/tv/10").status_code == 200
        assert calls["/3/person/1/combined_credits"] == calls["/3/tv/10"] == 2
        assert statements and all(sql.lstrip().startswith("SELECT") for sql in statements)
    assert snapshot(database) == before
    print(f"20 people, 100 works, {len(before[0])} unchanged tables, files={before[2]}")


def test_unavailable_tmdb_reads_existing_filmography(tmp_path, monkeypatch):
    database = MovieDatabase(tmp_path / "legacy.db")
    database.initialize()
    with closing(database.connect()) as connection, connection:
        connection.execute(
            """
            INSERT INTO people (id, tmdb_id, name, display_name, last_refreshed_at, next_refresh_at)
            VALUES (1, 100, 'Person', 'Person', CURRENT_TIMESTAMP, '2099-01-01')
            """
        )
        connection.execute(
            """
            INSERT INTO person_filmography (
                person_id, credit_key, tmdb_movie_id, credit_kind, title, original_title
            ) VALUES (1, 'legacy', 10, 'cast', 'Legacy', 'Legacy')
            """
        )

    def unavailable(_url, _headers, _timeout):
        raise TMDBAPIError("offline")

    monkeypatch.setattr(TMDBClient, "from_environment", lambda: TMDBClient("fixture-token", transport=unavailable))
    before = snapshot(database)
    with TestClient(create_app(database.path)) as client:
        person = client.get("/api/people/1").json()
        assert person["filmography"][0]["title"] == "Legacy"
        assert client.get("/api/people/filmography/movie/10").status_code == 502
    assert snapshot(database) == before


def test_explicit_import_links_one_movie_without_importing_filmography(tmp_path, monkeypatch):
    database = MovieDatabase(tmp_path / "import.db")
    card, sources = MovieCardBuilder().build(FakeTMDB().get_movie_bundle(758866))
    payload = MovieDraftImportRequest(movie=card, sources=sources, watched=False)

    class ImportTMDB(PeopleTMDB):
        def get_movie_credits(self, tmdb_id):
            assert tmdb_id == 758866
            return super().get_movie_credits(100)

    monkeypatch.setattr(TMDBClient, "from_environment", ImportTMDB)
    with TestClient(create_app(database.path)) as client:
        result = client.post("/api/movies/import", json=payload.model_dump(by_alias=True, mode="json"))
        assert result.status_code == 201, result.text
    with closing(database.connect()) as connection:
        assert connection.execute("SELECT count(*) FROM movies").fetchone()[0] == 1
        assert connection.execute("SELECT count(*) FROM people").fetchone()[0] == 1
        assert connection.execute("SELECT count(*) FROM movie_credits WHERE person_id IS NOT NULL").fetchone()[0] == 1
        assert connection.execute("SELECT count(*) FROM person_filmography").fetchone()[0] == 0


def test_cache_limits_entries_bytes_and_ttl(tmp_path, monkeypatch):
    now = 0
    monkeypatch.setattr(filmography, "monotonic", lambda: now)
    repository = PeopleRepository(MovieDatabase(tmp_path / "unused.db"))
    entries = FilmographyService(repository, max_entries=2, max_bytes=80, ttl=30)
    assert entries._load(("movie", 1), lambda: "old") == "old"
    assert entries._load(("movie", 1), lambda: "unexpected") == "old"
    entries._load(("movie", 2), lambda: "two")
    entries._load(("movie", 3), lambda: "three")
    assert entries._load(("movie", 1), lambda: "new") == "new"
    now = 30
    assert entries._load(("movie", 1), lambda: "expired") == "expired"

    sizes = FilmographyService(repository, max_entries=10, max_bytes=12, ttl=30)
    sizes._load(("movie", 1), lambda: "small")
    sizes._load(("movie", 2), lambda: "other")
    assert sizes._load(("movie", 1), lambda: "evicted") == "evicted"
    assert sizes._load(("movie", 3), lambda: "oversized" * 2) == "oversized" * 2
    assert sizes._load(("movie", 3), lambda: "fresh") == "fresh"


def test_concurrent_requests_share_one_upstream_call(tmp_path, monkeypatch):
    service = FilmographyService(PeopleRepository(MovieDatabase(tmp_path / "unused.db")))
    entered = Event()
    joined = Event()
    calls = []

    class ObservedFuture(Future):
        def result(self, timeout=None):
            joined.set()
            return super().result(timeout)

    def transport(url, _headers, _timeout):
        calls.append(url)
        entered.set()
        assert joined.wait(5)
        return upstream_work("tv", 42)

    monkeypatch.setattr(filmography, "Future", ObservedFuture)
    monkeypatch.setattr(TMDBClient, "from_environment", lambda: TMDBClient("fixture-token", transport=transport))
    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(service.get_work, "tv", 42)
        assert entered.wait(5)
        second = pool.submit(service.get_work, "tv", 42)
        assert first.result(timeout=5) == second.result(timeout=5)
    assert len(calls) == 1
