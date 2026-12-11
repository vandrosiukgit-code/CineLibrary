import pytest
from sqlite3 import OperationalError
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit
from fastapi.testclient import TestClient

from app.agents.movie_librarian import MovieLibrarian, MovieLibrarianOutputError
from app.clients.tmdb import TMDBAPIError, TMDBClient
from app.main import create_app
from app.schemas.movies import MovieDraftImportRequest
from app.services.library_import import LibraryImportService
from app.services.movie_card_builder import MovieCardBuilder, MovieCardBuilderError


def identified_command(movie_input="Drive My Car"):
    return {
        "action": "submit_movie_identification",
        "arguments": {
            "inputText": movie_input,
            "status": "identified",
            "confidence": 0.98,
            "tmdbId": 758866,
            "originalTitle": "ドライブ・マイ・カー",
            "releaseYear": 2021,
            "reason": "TMDB candidate matches the translated title and year.",
            "candidates": [],
        },
    }


class FakeBrain:
    def __init__(self, movie_input="Drive My Car"):
        self.messages = [
            {
                "action": "search_tmdb_movie",
                "arguments": {"query": movie_input, "year": None},
            },
            identified_command(movie_input),
        ]
        self.calls = []

    def next_action(self, system_instruction, movie_input, history):
        self.calls.append((system_instruction, movie_input, history))
        return self.messages.pop(0)


class FakeTMDB:
    def __init__(self):
        self.bundle_calls = []

    def search_movie(self, query, year=None):
        return [
            {
                "tmdbId": 758866,
                "title": "Сядь за руль моей машины",
                "originalTitle": "ドライブ・マイ・カー",
                "originalLanguage": "ja",
                "releaseYear": 2021,
                "overview": "Описание",
            }
        ]

    def get_movie_candidate(self, tmdb_id):
        return self.search_movie("Drive My Car")[0]

    def get_movie_bundle(self, tmdb_id):
        self.bundle_calls.append(tmdb_id)
        cast = [
            {
                "name": f"Actor {index}",
                "original_name": f"俳優 {index}",
                "order": index,
            }
            for index in range(12)
        ]
        return {
            "localized": {
                "id": 758866,
                "title": "Сядь за руль моей машины",
                "original_title": "ドライブ・マイ・カー",
                "original_language": "ja",
                "release_date": "2021-08-18",
                "runtime": 179,
                "overview": "Режиссёр переживает потерю жены.",
                "poster_path": "/poster.jpg",
                "vote_average": 7.4,
                "genres": [{"id": 18, "name": "Драма"}],
                "production_companies": [{"name": "Bitters End"}],
                "external_ids": {"imdb_id": "tt14039582"},
                "release_dates": {
                    "results": [
                        {"iso_3166_1": "UA", "release_dates": []},
                        {
                            "iso_3166_1": "US",
                            "release_dates": [{"certification": "NR"}],
                        },
                    ]
                },
                "credits": {
                    "cast": cast,
                    "crew": [
                        {"name": "Ryusuke Hamaguchi", "job": "Director"},
                        {"name": "Teruhisa Yamamoto", "job": "Producer"},
                        {"name": "Executive", "job": "Executive Producer"},
                        {"name": "Ryusuke Hamaguchi", "job": "Screenplay"},
                        {"name": "Eiko Ishibashi", "job": "Original Music Composer"},
                        {"name": "Hidetoshi Shinomiya", "job": "Director of Photography"},
                    ],
                },
            },
            "english": {
                "title": "Drive My Car",
                "original_title": "ドライブ・マイ・カー",
                "release_date": "2021-08-18",
                "runtime": 179,
                "overview": "English overview",
                "poster_path": "/poster.jpg",
                "genres": [{"id": 18, "name": "Drama"}],
                "production_countries": [{"name": "Japan"}],
            },
        }


class FakeRepository:
    def __init__(self, existing=None):
        self.existing = existing
        self.lookups = []

    def find_by_tmdb_id(self, tmdb_id):
        self.lookups.append(tmdb_id)
        return self.existing


def test_brain_identifies_and_python_builds_card_from_tmdb():
    tmdb = FakeTMDB()
    librarian = MovieLibrarian(FakeBrain(), tmdb, FakeRepository())

    result = librarian.research_movie("Drive My Car")

    assert result.status == "draft_ready"
    assert result.movie.original_title == "ドライブ・マイ・カー"
    assert result.movie.title == "Сядь за руль моей машины"
    assert result.movie.tmdb_rating == 7.4
    assert result.movie.imdb_rating is None
    assert result.movie.certification.country == "US"
    assert len([c for c in result.movie.credits if c.credit_type == "actor"]) == 10
    assert {c.credit_type for c in result.movie.credits} == {
        "actor",
        "director",
        "producer",
        "writer",
        "composer",
    }
    assert all(c.person_id is None for c in result.movie.credits)
    assert all(c.display_name == c.canonical_name for c in result.movie.credits)
    assert result.movie.credits[0].canonical_name == "Actor 0"
    assert tmdb.bundle_calls == [758866]


@pytest.mark.parametrize(
    ("localized_runtime", "english_runtime", "expected_runtime"),
    [
        (90, 120, 90),
        (0, 120, 120),
        (-1, 120, 120),
        (0, 0, None),
        (None, -1, None),
        (True, "unknown", None),
    ],
)
def test_tmdb_card_runtime_uses_first_positive_integer(
    localized_runtime, english_runtime, expected_runtime,
):
    bundle = FakeTMDB().get_movie_bundle(758866)
    bundle["localized"]["runtime"] = localized_runtime
    bundle["english"]["runtime"] = english_runtime

    card, _ = MovieCardBuilder().build(bundle)

    assert card.runtime_minutes == expected_runtime


@pytest.mark.parametrize(
    ("russian", "english", "translations", "expected"),
    [
        (" Русский ", "English", [("ru", "Перевод")], "Русский"),
        ("", "English", [("ru", "Перевод")], "Перевод"),
        (None, " English ", [("en", "Translation"), ("fr", "Français")], "English"),
        ("", "", [("fr", "Français"), ("en", "Translation")], "Translation"),
        ("", "", [("de", "Deutsch"), ("fr", "Français")], "Français"),
        (" ", "", [("fr", " "), ("de", "Deutsch")], "Deutsch"),
        (None, " ", [("fr", None)], None),
        (None, None, None, None),
    ],
)
def test_movie_bundle_selects_draft_overview_without_extra_requests(
    russian, english, translations, expected,
):
    tmdb_id = 347355
    title = "Jamel et ses amis au Marrakech du rire 2015"
    details = {
        "id": tmdb_id, "title": title, "original_title": title,
        "original_language": "fr", "release_date": "2015-06-14", "runtime": 0,
    }
    localized = {**details, "overview": russian}
    if translations is not None:
        localized["translations"] = {"translations": [
            {"iso_639_1": language, "data": {"overview": text}}
            for language, text in translations
        ]}
    transport = Mock(side_effect=[localized, {**details, "overview": english}])
    tmdb = TMDBClient("fixture-token", transport=transport)

    card, _ = MovieCardBuilder().build(tmdb.get_movie_bundle(tmdb_id))

    assert card.overview == expected
    assert "translations" not in card.model_dump()
    requests = [urlsplit(call.args[0]) for call in transport.call_args_list]
    assert [request.path for request in requests] == ["/3/movie/347355"] * 2
    russian_query, english_query = (parse_qs(request.query) for request in requests)
    assert russian_query["language"] == ["ru-RU"]
    assert set(russian_query["append_to_response"][0].split(",")) == {
        "credits", "external_ids", "release_dates", "translations",
    }
    assert english_query == {"language": ["en-US"]}


@pytest.mark.parametrize(
    ("imdb_id", "expected_id"),
    [(" tt14039582 ", "tt14039582"), ("tt123", None), ("invalid", None), (42, None), (" ", None)],
)
def test_tmdb_card_normalizes_optional_imdb_id(imdb_id, expected_id):
    bundle = FakeTMDB().get_movie_bundle(758866)
    bundle["localized"]["external_ids"] = {"imdb_id": imdb_id}

    card, _ = MovieCardBuilder().build(bundle)

    assert card.imdb_id == expected_id


def test_import_tmdb_card_with_null_collections_and_invalid_optional_data(tmp_path):
    tmdb = FakeTMDB()
    bundle = tmdb.get_movie_bundle(758866)
    bundle["localized"].update(
        external_ids={"imdb_id": "invalid"}, original_language=" ", overview=" ",
        poster_path=" ", vote_average=11, genres=None, production_companies=None,
        credits={"cast": None, "crew": None},
        release_dates={"results": [{"iso_3166_1": "US", "release_dates": None}]},
    )
    bundle["english"].update(production_countries=None, genres=None, poster_path=None)
    tmdb.get_movie_bundle = Mock(return_value=bundle)
    librarian = MovieLibrarian(FakeBrain(), tmdb, FakeRepository())

    draft = librarian.research_movie("Drive My Car")

    assert draft.status == "draft_ready"
    assert draft.movie.overview == "English overview"
    assert draft.movie.certification is None
    assert draft.movie.countries == draft.movie.genres == draft.movie.credits == []
    assert draft.movie.production_companies == []
    with TestClient(create_app(tmp_path / "optional-metadata.db")) as client:
        client.app.state.movie_repository.import_draft(
            MovieDraftImportRequest(movie=draft.movie, sources=draft.sources)
        )
        response = client.get("/api/movies", params={"personalLibrary": "true"})

    assert response.status_code == 200
    (movie,) = response.json()
    assert movie["tmdbId"] == 758866
    assert movie["overview"] == "English overview"
    assert movie["imdbId"] is movie["originalLanguage"] is movie["tmdbRating"] is movie["posterUrl"] is None


def test_import_genres_uses_tmdb_id_across_name_changes(tmp_path):
    card, sources = MovieCardBuilder().build(FakeTMDB().get_movie_bundle(758866))
    drama = card.genres[0]
    assert drama.tmdb_id == 18
    renamed = drama.model_copy(update={"canonical_name": "Drama renamed", "display_name": "Драмы"})
    homonym = drama.model_copy(update={"tmdb_id": 999, "display_name": "Драмы"})
    legacy = drama.model_copy(update={"tmdb_id": None, "canonical_name": "  DRAMA "})

    with TestClient(create_app(tmp_path / "genre-identity.db")) as client:
        repository = client.app.state.movie_repository
        first = repository.import_draft(MovieDraftImportRequest(movie=card, sources=sources))
        second_card = card.model_copy(update={
            "tmdb_id": 758867, "imdb_id": None, "genres": [renamed, renamed, homonym, legacy],
        })
        second = repository.import_draft(MovieDraftImportRequest(movie=second_card, sources=sources))
        movie = client.get(f"/api/movies/{second['id']}").json()

    assert [genre["tmdbId"] for genre in movie["genres"]] == [18, 999, None]
    assert movie["genres"][0]["id"] == first["genres"][0]["id"]
    assert movie["genres"][0]["displayName"] == movie["genres"][1]["displayName"] == "Драмы"


@pytest.mark.parametrize("identity", [{"id": None}, {"release_date": "1800-01-01"}])
def test_tmdb_card_still_rejects_invalid_movie_identity(identity):
    bundle = FakeTMDB().get_movie_bundle(758866)
    bundle["localized"].update(identity)
    with pytest.raises(MovieCardBuilderError):
        MovieCardBuilder().build(bundle)


def test_research_reports_tmdb_access_without_exposing_response():
    tmdb = FakeTMDB()
    tmdb.get_movie_bundle = Mock(side_effect=TMDBAPIError("private fixture text", status_code=403))
    librarian = MovieLibrarian(FakeBrain(), tmdb, FakeRepository())

    (result,) = librarian.research_movies(["Drive My Car"])

    assert result.status == "failed"
    assert "Проверьте ключ TMDB" in result.issues[0]
    assert "private fixture text" not in result.issues[0]


def test_import_reports_sqlite_failure_without_exposing_details(tmp_path, monkeypatch, caplog):
    card, sources = MovieCardBuilder().build(FakeTMDB().get_movie_bundle(758866))
    payload = MovieDraftImportRequest(movie=card, sources=sources)
    with TestClient(create_app(tmp_path / "import-error.db")) as client:
        monkeypatch.setattr(
            client.app.state.movie_repository, "import_draft",
            Mock(side_effect=OperationalError("private fixture text")),
        )
        response = client.post("/api/movies/import", json=payload.model_dump(by_alias=True, mode="json"))

    assert response.status_code == 503
    assert "сохранить фильм в базе данных" in response.json()["detail"]
    assert "private fixture text" not in response.text + caplog.text


def test_invalid_draft_logs_field_without_raw_tmdb_value(caplog):
    bundle = FakeTMDB().get_movie_bundle(758866)
    bundle["localized"].update(original_title="", release_date="1800-01-01")
    bundle["english"]["original_title"] = ""

    with pytest.raises(MovieCardBuilderError, match="не прошли проверку"):
        MovieCardBuilder().build(bundle)

    assert "releaseYear" in caplog.text and "originalTitle" in caplog.text
    assert "1800" not in caplog.text


@pytest.mark.parametrize(
    ("votes", "expected_rating"),
    [(0, None), (1, 0.0)],
)
def test_tmdb_vote_count_controls_rating_in_catalog(tmp_path, votes, expected_rating):
    tmdb = FakeTMDB()
    bundle = tmdb.get_movie_bundle(758866)
    bundle["localized"].update(vote_average=0.0, vote_count=votes)
    tmdb.get_movie_bundle = Mock(return_value=bundle)
    librarian = MovieLibrarian(FakeBrain(), tmdb, FakeRepository())
    draft = librarian.research_movie("Drive My Car")

    with TestClient(create_app(tmp_path / "catalog.db")) as client:
        client.app.state.movie_repository.import_draft(
            MovieDraftImportRequest(movie=draft.movie, sources=draft.sources)
        )
        response = client.get("/api/movies", params={"personalLibrary": "true"})

    assert response.status_code == 200
    assert [movie["tmdbRating"] for movie in response.json()] == [expected_rating]


def test_existing_tmdb_movie_is_not_downloaded_again():
    tmdb = FakeTMDB()
    repository = FakeRepository(existing={"id": 42})
    librarian = MovieLibrarian(FakeBrain(), tmdb, repository)

    result = librarian.research_movie("Drive My Car")

    assert result.status == "already_exists"
    assert result.existing_movie_id == 42
    assert result.movie is None
    assert tmdb.bundle_calls == []


def test_brain_cannot_select_unobserved_tmdb_id():
    brain = FakeBrain()
    brain.messages[1] = identified_command()
    brain.messages[1]["arguments"] = {
            "inputText": "Drive My Car",
            "status": "identified",
            "confidence": 0.99,
            "tmdbId": 999999,
            "originalTitle": "Invented",
            "releaseYear": 2021,
            "reason": "Invented ID",
            "candidates": [],
        }
    librarian = MovieLibrarian(brain, FakeTMDB(), FakeRepository())

    with pytest.raises(MovieLibrarianOutputError):
        librarian.identify("Drive My Car")


def test_batch_failure_does_not_stop_other_movies():
    class FailingThenWorkingBrain(FakeBrain):
        def __init__(self):
            super().__init__()
            self.first = True

        def next_action(self, system_instruction, movie_input, history):
            if self.first:
                self.first = False
                return {"action": "invalid", "arguments": {}}
            return super().next_action(system_instruction, movie_input, history)

    librarian = MovieLibrarian(
        FailingThenWorkingBrain(), FakeTMDB(), FakeRepository()
    )
    results = librarian.research_movies(["Broken", "Drive My Car"])

    assert results[0].status == "failed"
    assert results[1].status == "draft_ready"


def test_research_endpoint_uses_nano_and_tmdb_tools(monkeypatch, tmp_path):
    make_brain = Mock(return_value=FakeBrain())
    monkeypatch.setattr(
        "app.api.routes.movie_librarian.ReplicateClient.from_environment",
        make_brain,
    )
    monkeypatch.setattr(
        "app.api.routes.movie_librarian.TMDBClient.from_environment",
        lambda: FakeTMDB(),
    )
    app = create_app(tmp_path / "movies-test.db")

    with TestClient(app) as client:
        response = client.post(
            "/api/agents/movie-librarian-1/research",
            json={"movies": ["Drive My Car"]},
        )
        assert response.status_code == 200
        make_brain.assert_called_once_with(model="openai/gpt-5-nano")
        result = response.json()["results"][0]
        assert result["status"] == "draft_ready"
        assert result["movie"]["originalTitle"] == "ドライブ・マイ・カー"

        import_response = client.post(
            "/api/movies/import",
            json={
                "movie": result["movie"],
                "sources": result["sources"],
                "watched": True,
                "availability": "missing",
            },
        )
        assert import_response.status_code == 201
        imported = import_response.json()
        assert imported["tmdbId"] == 758866
        assert imported["tmdbRating"] == 7.4
        assert imported["imdbRating"] is None
        assert imported["userData"]["watched"] is True
        assert len(client.get("/api/movies").json()) == 1


def test_library_import_job_uses_nano(monkeypatch, tmp_path):
    make_brain = Mock(return_value=FakeBrain())
    monkeypatch.setattr("app.api.routes.movie_librarian.ReplicateClient.from_environment", make_brain)
    monkeypatch.setattr("app.api.routes.movie_librarian.TMDBClient.from_environment", FakeTMDB)
    with TestClient(create_app(tmp_path / "catalog.db")) as client:
        start_job = Mock(return_value={"jobId": "test-job", "status": "pending", "logs": []})
        monkeypatch.setattr(client.app.state.library_import_jobs, "start", start_job)
        response = client.post(
            "/api/agents/movie-librarian-1/library-import/jobs", json={"text": "Drive My Car"},
        )
        assert response.status_code == 202, response.text
        make_brain.assert_called_once_with(model="openai/gpt-5-nano")
        start_job.assert_called_once()


def test_file_discovery_then_explicit_add_preserves_identity_and_watch_history(tmp_path):
    with TestClient(create_app(tmp_path / "catalog.db")) as client:
        movies = client.app.state.movie_repository
        tmdb = FakeTMDB()
        librarian = MovieLibrarian(FakeBrain(), tmdb, movies)
        importer = LibraryImportService(librarian=librarian, movies=movies, people_sync=Mock())
        result = importer.run(["Drive My Car"], lambda _: None, lambda: False, mark_existing_watched=False)
        movie_id = result["items"][0]["movie_id"]
        assert movie_id is not None
        shared = movies.get_movie(movie_id)
        assert not shared["in_library"] and not shared["user_data"]["watched"]
        draft = MovieLibrarian(FakeBrain(), FakeTMDB(), FakeRepository()).research_movies(["Drive My Car"])[0]
        added = movies.import_draft(MovieDraftImportRequest(movie=draft.movie, sources=draft.sources))
        assert added["id"] == movie_id and added["in_library"]
        assert not added["user_data"]["watched"] and not added["has_personal_marks"]
        assert added["availability"] == shared["availability"]


def test_research_endpoint_requires_both_api_credentials(monkeypatch, tmp_path):
    monkeypatch.delenv("REPLICATE_API_TOKEN", raising=False)
    monkeypatch.delenv("TMDB_READ_ACCESS_TOKEN", raising=False)
    app = create_app(tmp_path / "movies-test.db")

    with TestClient(app) as client:
        response = client.post(
            "/api/agents/movie-librarian-1/research",
            json={"movies": ["Arrival"]},
        )

    assert response.status_code == 503
    assert response.json()["detail"] == "REPLICATE_API_TOKEN is not configured"
