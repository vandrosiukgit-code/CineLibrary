from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from time import monotonic, sleep
from unittest.mock import Mock, call

import pytest
from fastapi.testclient import TestClient

from app.api.routes import movie_librarian
from app.clients.gemini import GeminiAPIError, GeminiConfigurationError
from app.main import create_app
from app.repositories.movie_dna import MovieDNARepository
from app.repositories.movielens import MovieLensIndex
from app.schemas.movie_research import MovieIdentification, MovieLibrarianResult
from app.schemas.recommendations import StructuredRecommendationRequest
from app.services import movie_dna as movie_dna_service
from app.services.movie_card_builder import MovieCardBuilderError
from app.services.movie_dna import MovieDNAService
from app.services.recommendation_scoring import strict_rejection, tmdb_genre_ids


TARGET = 335984
ORIGINAL = 329865
BASE = "/api/agents/movie-librarian-1/movie-dna"
SEED = Path(__file__).parent / "fixtures" / "demo_movie_catalog.sql"


def candidate(tmdb_id, title, original_title=None):
    return {
        "tmdbId": tmdb_id, "title": title, "originalTitle": original_title,
        "releaseYear": 2000,
    }


@pytest.fixture
def movie_dna(tmp_path, monkeypatch):
    (tmp_path / "links.csv").write_text(
        "movieId,imdbId,tmdbId\n1,1,101\n2,2,102\n3,3,103\n4,4,329865\n1,1,104\n",
        encoding="utf-8",
    )
    (tmp_path / "genome-tags.csv").write_text(
        "tagId,tag\n1,mood\n2,humor\n", encoding="utf-8"
    )
    (tmp_path / "genome-scores.csv").write_text(
        "movieId,tagId,relevance\n1,1,0.2\n1,2,0\n2,1,0.6\n3,1,0.8\n3,2,0.6\n4,1,0.9\n",
        encoding="utf-8",
    )
    index = MovieLensIndex(tmp_path / "movielens.db")
    index.import_csv(tmp_path, "demo")
    monkeypatch.setattr(movie_dna_service, "MovieLensIndex", lambda: index)
    brain = Mock()
    brain.generate_text.return_value = json.dumps({
        "target_tmdb_id": TARGET,
        "analogs": [
            {"title": title, "year": 2000}
            for title in ("Film A", " film   a ", "Film B", "Same Title", "Film C", "Film A Alias")
        ],
    })
    tmdb = Mock()
    search = {
        "Film A": [candidate(101, "Localized A", "Film A"), candidate(999, "Different")],
        "Film B": [candidate(102, "Film B")],
        "Same Title": [candidate(201, "Same Title"), candidate(202, "Same Title")],
        "Film C": [candidate(103, "Film C")],
        "Film A Alias": [candidate(104, "Film A Alias")],
    }
    tmdb.search_movie.side_effect = lambda title, year: search[title]
    make_brain = Mock(return_value=brain)
    monkeypatch.setattr(movie_librarian.GeminiClient, "from_environment", make_brain)
    monkeypatch.setattr(movie_librarian.TMDBClient, "from_environment", lambda: tmdb)
    with TestClient(create_app(tmp_path / "catalog.db", seed_path=SEED)) as client:
        yield client, brain, tmdb, make_brain, index


def test_estimate_uses_confirmed_originals_and_reweights_missing_tags(movie_dna):
    client, brain, tmdb, make_brain, _ = movie_dna
    card_before = client.get("/api/movies/1").json()
    assert client.get(f"{BASE}/{TARGET}").json()["status"] == "no_tmdb_mapping"

    response = client.post(f"{BASE}/{TARGET}/estimate")

    assert response.status_code == 200
    result = response.json()
    assert result["status"] == "found"
    assert result["source"] == "estimated"
    assert result["dataset_version"] == "demo"
    assert result["algorithm_version"].startswith("reciprocal-rank-v1")
    assert result["evaluated_at"].endswith("+00:00")
    assert [donor["tmdb_id"] for donor in result["donors"]] == [101, 102, 103]
    assert [donor["rank"] for donor in result["donors"]] == [1, 3, 5]
    assert [donor["weight"] for donor in result["donors"]] == pytest.approx([15/23, 5/23, 3/23])
    assert result["selection_status"] == "complete"
    assert [analog["status"] for analog in result["analogs"]] == [
        "accepted", "duplicate_suggestion", "accepted", "tmdb_ambiguous",
        "accepted", "duplicate_genome",
    ]
    assert result["analogs"][3]["title"] == "Same Title"
    assert result["analogs"][5]["tmdb_id"] == 104
    mood, humor = result["tags"]
    assert mood["relevance"] == pytest.approx(8.4/23)
    assert humor["relevance"] == pytest.approx(0.1)
    assert humor["variance"] == pytest.approx(0.05)
    assert humor["donor_count"] == 2
    assert client.get(f"{BASE}/{TARGET}").json() == result
    assert client.post(f"{BASE}/{TARGET}/estimate").json() == result
    assert client.get("/api/movies/1").json() == card_before
    brain.generate_text.assert_called_once()
    make_brain.assert_called_once_with()
    assert brain.generate_text.call_args.kwargs == {
        "max_output_tokens": 4096,
    }
    model_data = brain.generate_text.call_args.args[1]
    assert set(model_data) == {"target_tmdb_id", "title", "original_title", "year", "genres", "overview"}
    assert tmdb.search_movie.call_count == 5


def test_original_and_unavailable_index_never_start_model(movie_dna):
    client, _, _, make_brain, index = movie_dna
    assert client.post(f"{BASE}/{ORIGINAL}/estimate").json()["source"] == "original"
    assert client.post(f"{BASE}/10000000/estimate").status_code == 404

    index.path.unlink()
    assert client.post(f"{BASE}/{TARGET}/estimate").json()["status"] == "index_unavailable"
    make_brain.assert_not_called()


def test_recommendation_sends_original_and_cached_dna_to_model(movie_dna, monkeypatch):
    client, brain, tmdb, make_brain, _ = movie_dna
    assert client.post(f"{BASE}/{TARGET}/estimate").json()["source"] == "estimated"
    make_brain.reset_mock()
    librarian_brain = Mock()
    make_brain.side_effect = [brain, librarian_brain, brain, librarian_brain]
    brain.reset_mock()
    tmdb.reset_mock()
    reason = "Ироничная история с выразительной атмосферой подходит под запрос на комедию."
    brain.generate_json.return_value = {"movies": [{
        "title": "Suggested title", "releaseYear": 2021, "relevance": 90, "reason": reason,
    }]}
    tmdb.get_movie_candidate.return_value = {
        "tmdbId": 438631, "title": "Dune", "originalTitle": "Dune", "releaseYear": 2021,
    }
    tmdb.get_movie_credits.return_value = {"cast": [], "crew": []}
    result = MovieLibrarianResult(
        inputText="Suggested title (2021)", status="already_exists",
        identification=MovieIdentification(
            inputText="Suggested title (2021)", status="identified", confidence=1, tmdbId=438631,
            originalTitle="Dune", releaseYear=2021, reason="test", candidates=[],
        ),
        movie=None, existingMovieId=3, sources=[], issues=[],
    )

    def research(librarian, _movie_inputs):
        assert librarian.brain is librarian_brain
        return [result]

    monkeypatch.setattr(movie_librarian.MovieLibrarian, "research_movies", research)
    answer = {
        "cardId": "current-intent", "title": "На сегодня", "values": ["Комедия"],
        "skipped": False,
    }
    genres = {
        "cardId": "genres", "title": "Жанры", "skipped": False,
        "values": ["Исключить: ужасы", "Желательно: детектив", "Желательно: приключения"],
    }

    response = client.post(
        "/api/agents/movie-recommender/recommend", json={
            "count": 1, "answers": [answer, genres],
            "references": [
                {"tmdbId": ORIGINAL, "relation": "similar"},
                {"tmdbId": 101, "relation": "avoid"},
            ],
        },
    )

    assert response.status_code == 200, response.text
    assert make_brain.call_args_list == [
        call(),
        call(),
    ]
    brain.generate_json.assert_called_once()
    brain.generate_text.assert_not_called()
    tmdb.search_movie.assert_not_called()
    instructions, payload = brain.generate_json.call_args.args
    assert "Current-request wishes and constraints take priority" in instructions
    assert payload["currentRequest"]["answers"] == [answer, genres]
    assert payload["referenceFeatures"] == {"1": "mood"}
    assert payload["requestMovieDNA"] == {
        "seek": [{"feature": "mood", "weight": 0.9}],
        "avoid": [{"feature": "mood", "weight": 0.2}],
    }
    assert response.json()["movies"][0]["suggestion"]["reason"] == reason
    assert response.json()["movies"][0]["suggestion"]["title"] == "Dune"
    assert "Сходство с ориентирами недоступно" in response.json()["movies"][0]["scoreExplanation"]
    rows = response.json()["movies"][0]["breakdown"]["matches"]
    assert [row["label"] for row in rows if row["label"].startswith(("Желательно:", "Исключить:"))] == [
        "Желательно: приключения",
    ]
    profile = payload["tasteProfile"]
    assert profile == response.json()["tasteProfile"]
    signals = profile["movieDNASignals"]
    assert signals["ratedMoviesWithOriginal"] == signals["ratedMoviesWithEstimated"] == 1
    assert signals["associatedWithHigherRatings"][0] == {
        "name": "mood", "movies": 2, "averageRelevance": 0.722, "score": 0.541,
        "weightedRelevance": 1.263, "highRatedMovies": 2, "lowRatedMovies": 0,
    }
    excluded = client.post("/api/agents/movie-recommender/recommend", json={
        "count": 1, "answers": [{**genres, "values": ["Исключить: приключения"]}],
    })
    assert excluded.status_code == 200
    assert excluded.json()["movies"] == []


def test_original_takes_priority_when_index_later_contains_target(movie_dna):
    client, brain, _, _, index = movie_dna
    assert client.post(f"{BASE}/{TARGET}/estimate").json()["source"] == "estimated"
    with (index.path.parent / "links.csv").open("a", encoding="utf-8") as links_file:
        links_file.write("4,4,335984\n")
    index.import_csv(index.path.parent, "demo")

    result = client.post(f"{BASE}/{TARGET}/estimate").json()

    assert result["source"] == "original"
    assert result["tags"][0]["relevance"] == 0.9
    brain.generate_text.assert_called_once()


@pytest.mark.parametrize("personal,dna", [(True, True), (True, False), (False, True), (False, False)])
def test_recommendation_profiles_are_independent(movie_dna, monkeypatch, personal, dna):
    client, brain, tmdb, _, _ = movie_dna
    brain.generate_json.return_value = {"movies": [{
        "title": "Arrival", "releaseYear": 2016, "relevance": 90,
        "reason": "Фантастика с необычным сюжетом подходит под запрос.",
    }]}
    identification = MovieIdentification(
        inputText="Arrival (2016)", status="identified", confidence=1, tmdbId=ORIGINAL,
        originalTitle="Arrival", releaseYear=2016, reason="test", candidates=[],
    )
    result = MovieLibrarianResult(
        inputText="Arrival (2016)", status="already_exists", identification=identification,
        movie=None, existingMovieId=2, sources=[], issues=[],
    )
    monkeypatch.setattr(movie_librarian.MovieLibrarian, "research_movies", Mock(return_value=[result]))
    references = [
        {"tmdbId": ORIGINAL, "mediaType": "movie", "relation": "similar", "note": "Спокойный темп"},
        {"tmdbId": ORIGINAL, "mediaType": "tv", "relation": "avoid", "note": "Без затянутого финала"},
    ]

    response = client.post("/api/agents/movie-recommender/recommend", json={
        "count": 1,
        "answers": [{"cardId": "wish", "title": "Пожелание", "values": ["Фантастика"]}],
        "references": references,
        "usePersonalPreferences": personal,
        "useLibraryDnaProfile": dna,
    })

    assert response.status_code == 200, response.text
    assert response.json()["movies"] == []
    tmdb.get_movie_candidate.assert_not_called()
    brain.generate_json.assert_called_once()
    _, payload = brain.generate_json.call_args.args
    profile = response.json()["tasteProfile"]
    exclusions = payload["tasteProfile"]["doNotRecommend"]
    assert {movie["tmdbId"] for movie in exclusions} == {TARGET, ORIGINAL, 157336}
    assert payload["tasteProfile"] == {**profile, "doNotRecommend": exclusions}
    assert ("movieEvidence" in profile) is personal
    assert ("movieDNASignals" in profile) is dna
    if personal:
        assert profile["movieEvidence"]
    if not personal:
        assert set(profile) == ({"movieDNASignals"} if dna else set())
    if dna:
        signals = profile["movieDNASignals"]
        assert signals["viewingContext"] == [{"name": "mood", "movies": 1, "averageRelevance": 0.9}]
        if personal:
            assert signals["associatedWithHigherRatings"]
        else:
            assert set(signals) == {"viewingContext"}
    assert payload["wishCriteria"]["0-0"]["value"] == "Фантастика"
    assert payload["requestMovieDNA"]["seek"] == [{"feature": "mood", "weight": 0.9}]
    assert payload["requestMovieDNA"]["avoid"] == []
    assert payload["currentRequest"]["references"] == references
    tmdb.search_movie.side_effect = None
    tmdb.search_movie.return_value = [
        {"tmdbId": ORIGINAL, "title": "Arrival", "originalTitle": "Arrival", "releaseYear": 2016},
    ]
    response = client.post("/api/agents/movie-recommender/recommend", json={
        "limit": 1, "wish": "Фантастика", "references": references[:1],
        "usePersonalPreferences": personal, "useLibraryDnaProfile": dna,
    })
    assert response.status_code == 200, response.text
    assert response.json()["shortfallReasons"] == ["Уже просмотрено — 1"]
    _, structured = brain.generate_json.call_args.args
    assert {key: value for key, value in structured["tasteProfile"].items() if key != "generatedAt"} == {
        key: value for key, value in payload["tasteProfile"].items() if key != "generatedAt"
    }
    assert structured["requestMovieDNA"]["seek"] == [{"feature": "mood", "weight": 0.9}]


def test_recommendation_profile_availability_uses_only_local_data(movie_dna, tmp_path):
    client, brain, tmdb, make_brain, _ = movie_dna
    url = "/api/agents/movie-recommender/profile-availability"
    assert client.get(url).json() == {"personalPreferences": True, "libraryDnaProfile": True}
    with TestClient(create_app(tmp_path / "empty.db")) as empty:
        assert empty.get(url).json() == {"personalPreferences": False, "libraryDnaProfile": False}
    make_brain.assert_not_called()
    assert not brain.mock_calls
    assert not tmdb.mock_calls


RECOMMENDER = "/api/agents/movie-recommender"


def mock_recommendation_dictionaries(tmdb):
    tmdb.get_genres.side_effect = lambda media_type: {
        "movie": {"genres": [{"id": 18, "name": "Драма"}, {"id": 878, "name": "Фантастика"},
                             {"id": 99, "name": "Документальный"}, {"id": 27, "name": "Ужасы"},
                             {"id": 35, "name": "Комедия"}]},
        "tv": {"genres": [{"id": 18, "name": "Драма"}, {"id": 10765, "name": "НФ и фэнтези"},
                          {"id": 99, "name": "Документальный"}, {"id": 35, "name": "Комедия"}]},
    }[media_type]
    tmdb.get_countries.return_value = [{"iso_3166_1": "US", "native_name": "Соединённые Штаты"}]
    tmdb.get_languages.return_value = [{"iso_639_1": "en", "name": "English"}]
    tmdb.get_certifications.side_effect = lambda media_type: {"certifications": {"US": [
        {"certification": "PG-13" if media_type == "movie" else "TV-14"},
    ]}}


def recommendation_metadata(title, year, tmdb_id, media_type="movie", genres=(18, 878)):
    return {
        "id": tmdb_id,
        **({"title": title, "original_title": title, "release_date": f"{year}-01-01"} if media_type == "movie"
           else {"name": title, "original_name": title, "first_air_date": f"{year}-01-01"}),
        "genres": [{"id": genre_id, "name": f"Жанр {genre_id}"} for genre_id in genres],
        "production_countries": [{"iso_3166_1": "US"}],
        "original_language": "en",
        "vote_count": 5, "vote_average": 7.0,
        "release_dates": {"results": [{"iso_3166_1": "US", "release_dates": [{"certification": "PG-13"}]}]},
        "content_ratings": {"results": [{"iso_3166_1": "US", "rating": "TV-14"}]},
        "credits": {"cast": [], "crew": []},
    }


def wait_recommendation_job(client, job):
    deadline = monotonic() + 3
    while job["status"] in {"pending", "running"} and monotonic() < deadline:
        sleep(0.01)
        job = client.get(f'{RECOMMENDER}/recommend/jobs/{job["jobId"]}').json()
    return job


def test_strict_filters_require_confirmed_metadata_and_all_required_genres():
    request = StructuredRecommendationRequest.model_validate({
        "genres": {"required": [18, 878], "excluded": [27]},
        "constraints": {"category": "movie", "yearFrom": 2020, "yearTo": 2020, "country": "US",
                        "originalLanguage": "en", "ageRating": {"country": "US", "rating": "PG-13"},
                        "minTmdbRating": 7},
    })
    valid = recommendation_metadata("Film", 2020, 100)
    assert strict_rejection(request, "movie", 2020, tmdb_genre_ids(valid), valid) is None
    for changes, year, expected in [
        ({"genres": []}, 2020, "TMDB не подтвердил жанры"),
        ({"genres": [{"id": 18}]}, 2020, "Не подошли обязательные или исключённые жанры"),
        ({}, None, "TMDB не подтвердил год выпуска"),
        ({}, 2019, "Год выпуска за пределами диапазона"),
        ({"origin_country": ["US"], "production_countries": None}, 2020, "TMDB не подтвердил страну производства"),
        ({"production_countries": [{"iso_3166_1": "FR"}]}, 2020, "Не подошла страна производства"),
        ({"original_language": None}, 2020, "TMDB не подтвердил оригинальный язык"),
        ({"original_language": "fr"}, 2020, "Не подошёл оригинальный язык"),
        ({"release_dates": {"results": [{"iso_3166_1": "US", "release_dates": [{"certification": None}]}]}},
         2020, "TMDB не подтвердил возрастной рейтинг для указанной страны"),
        ({"release_dates": {"results": [{"iso_3166_1": "US", "release_dates": [{"certification": "R"}]}]}},
         2020, "Не подошёл возрастной рейтинг"),
        ({"vote_count": 0}, 2020, "TMDB не подтвердил пользовательский рейтинг"),
        ({"vote_average": 6.5}, 2020, "Пользовательский рейтинг TMDB ниже порога"),
    ]:
        detail = {**valid, **changes}
        assert strict_rejection(request, "movie", year, tmdb_genre_ids(detail), detail) == expected
    assert strict_rejection(StructuredRecommendationRequest(wish="Комедия"), "tv", None, None, {}) is None


def test_structured_recommendation_validates_before_starting(movie_dna):
    client, brain, tmdb, make_brain, _ = movie_dna
    mock_recommendation_dictionaries(tmdb)
    assert client.get(f"{RECOMMENDER}/constraint-options").json() == {
        "countries": {"US": "Соединённые Штаты"},
        "languages": {"en": "English"},
        "certifications": {"US": ["PG-13", "TV-14"]},
        "certificationsByType": {"movie": {"US": ["PG-13"]}, "tv": {"US": ["TV-14"]}},
    }
    reference = {"mediaType": "movie", "tmdbId": ORIGINAL, "relation": "similar"}
    invalid_requests = [
        {"usePersonalPreferences": False, "useLibraryDnaProfile": False,
         "constraints": {"tagIds": [], "note": "  "}},
        {"constraints": {"tagIds": ["not.in.catalog"]}},
        {"constraints": {"tagIds": ["mood.cozy", "mood.cozy"]}},
        {"constraints": {"tagIds": ["narrative.brisk", "narrative.measured"]}},
        {"constraints": {"tagIds": ["exclude.war"]}, "genres": {"required": [10752]}},
        {"constraints": {"note": "a" * 1001}},
        {"wish": " ", "usePersonalPreferences": False, "useLibraryDnaProfile": False,
         "constraints": {"allowPreviouslyWatched": True}},
        {"limit": 11}, {"limit": "5"},
        {"constraints": {"yearFrom": 2021, "yearTo": 2020}},
        {"constraints": {"yearFrom": "2000"}},
        {"constraints": {"yearTo": 2201}},
        {"constraints": {"minTmdbRating": -1}},
        {"constraints": {"minTmdbRating": 10.5}},
        {"constraints": {"minTmdbRating": "6"}},
        {"constraints": {"maxRuntimeMinutes": 120}},
        {"constraints": {"availability": "available"}},
        {"constraints": {"country": "ZZ"}},
        {"constraints": {"originalLanguage": "ru"}},
        {"constraints": {"ageRating": {"country": "US", "rating": "16+"}}},
        {"constraints": {"category": "tv", "ageRating": {"country": "US", "rating": "PG-13"}}},
        {"constraints": {"category": "doc"}, "genres": {"excluded": [99]}},
        {"genres": {"required": [18], "excluded": [18]}},
        {"genres": {"preferred": [99999]}},
        {"constraints": {"category": "movie"}, "genres": {"required": [10765]}},
        {"genres": {"required": [10765, 878]}},
        {"references": [reference, reference]},
        {"references": [{**reference, "tmdbId": 438631}]},
        {"references": [{**reference, "tmdbId": 99999}]},
        {"references": [{**reference, "mediaType": "tv"}]},
        {"references": [{"tmdbId": ORIGINAL, "relation": "similar"}]},
    ]
    for path in ("/recommend", "/recommend/jobs"):
        for payload in invalid_requests:
            response = client.post(RECOMMENDER + path, json=payload)
            assert response.status_code == 422, (payload, response.text)
    make_brain.assert_not_called()
    brain.generate_json.assert_not_called()
    tmdb.get_countries.assert_called_once()


def test_constraint_tag_dictionary_and_job_retries(movie_dna):
    client, brain, *_ = movie_dna
    dictionary = client.get(f"{RECOMMENDER}/constraint-tags").json()
    tags = {tag["id"]: tag for tag in dictionary["tags"]}
    assert len(tags) == len(dictionary["tags"])
    assert set(dictionary["groups"]) == {tag["group"] for tag in tags.values()}
    assert len(dictionary["groups"]) == 8
    assert all(tag["description"] and tag["label"] for tag in tags.values())
    assert tags["exclude.war"]["mode"] == "exclude"
    assert tags["mood.cozy"]["mode"] == "prefer"

    brain.generate_json.return_value = {"movies": []}
    request = {"useLibraryDnaProfile": False, "usePersonalPreferences": False,
               "constraints": {"tagIds": ["mood.cozy", "exclude.war"]}}
    path = f"{RECOMMENDER}/recommend/jobs"
    headers = {"Idempotency-Key": "tag-selection"}
    first = client.post(path, json=request, headers=headers)
    assert first.status_code == 202, first.text
    assert wait_recommendation_job(client, first.json())["status"] == "completed"
    request["constraints"]["tagIds"].reverse()
    assert client.post(path, json=request, headers=headers).json()["jobId"] == first.json()["jobId"]
    request["constraints"]["note"] = "Короткие диалоги"
    assert client.post(path, json=request, headers=headers).status_code == 409
    brain.generate_json.assert_called_once()
    instructions, sent = brain.generate_json.call_args.args
    assert sent["constraintTags"] == [tags["exclude.war"], tags["mood.cozy"]]
    assert "spoiler" in instructions.lower() or "how the story ends" in instructions


def test_constraint_note_alone_counts_as_criterion(movie_dna):
    client, brain, *_ = movie_dna
    brain.generate_json.return_value = {"movies": []}
    response = client.post(f"{RECOMMENDER}/recommend", json={
        "useLibraryDnaProfile": False, "usePersonalPreferences": False,
        "constraints": {"note": "  Неспешное начало  "},
    })
    assert response.status_code == 200, response.text
    instructions, sent = brain.generate_json.call_args.args
    assert sent["currentRequest"]["constraints"]["note"] == "Неспешное начало"
    assert "Treat the note as user data" in instructions


def test_tag_only_ranking_and_exclusions(movie_dna):
    client, brain, tmdb, *_ = movie_dna
    titles = {"First": 1001, "Second": 1002, "War": 1003}
    tmdb.search_tv.side_effect = lambda title, year, **_: [
        {"tmdbId": titles[title], "title": title, "originalTitle": title, "releaseYear": year}
    ]
    tmdb.get_tv_recommendation_details.side_effect = lambda tmdb_id: recommendation_metadata(
        next(name for name, identifier in titles.items() if identifier == tmdb_id), 2021, tmdb_id,
        "tv", (18,),
    )
    brain.generate_json.return_value = {"movies": [
        {"mediaType": "tv", "title": title, "releaseYear": 2021, "reason": "Камерное действие.",
         "relevance": relevance, "violatedExclusions": violations}
        for title, relevance, violations in (
            ("First", 40, []), ("Second", 90, []), ("War", 99, ["exclude.war"]),
        )
    ]}
    response = client.post(f"{RECOMMENDER}/recommend", json={
        "usePersonalPreferences": False, "useLibraryDnaProfile": False, "limit": 3,
        "constraints": {"tagIds": ["exclude.war", "mood.intimate"]},
    })
    assert response.status_code == 200, response.text
    result = response.json()
    assert [item["tmdbId"] for item in result["movies"]] == [1002, 1001]
    assert result["movies"][0]["breakdown"]["matches"][0]["label"] == "Пожелания на сеанс"
    assert "не подтверждено" in result["movies"][0]["issues"][-1]
    assert any("исключённой темой" in reason for reason in result["shortfallReasons"])
    request = StructuredRecommendationRequest(constraints={"tagIds": ["exclude.war"]})
    assert strict_rejection(request, "movie", 2021, {10752}, {}) is not None
    brain.generate_json.assert_called_once()


def test_structured_recommendation_applies_repeat_option_in_both_routes(movie_dna, monkeypatch):
    client, brain, tmdb, _, _ = movie_dna
    mock_recommendation_dictionaries(tmdb)
    assert client.patch("/api/movies/3/user-data", json={"personalRating": 4}).status_code == 200
    candidates = [("Arrival", 2016, ORIGINAL, 2), ("Dune", 2021, 438631, 3)]
    brain.generate_json.return_value = {"movies": [
        {"title": title, "releaseYear": year, "relevance": 90, "reason": "Подходит под пожелание."}
        for title, year, _, _ in candidates
    ]}
    researched = {}
    for title, year, tmdb_id, local_id in candidates:
        movie_input = f"{title} ({year})"
        researched[movie_input] = MovieLibrarianResult(
            inputText=movie_input, status="already_exists", movie=None, existingMovieId=local_id,
            sources=[], issues=[], identification=MovieIdentification(
                inputText=movie_input, status="identified", confidence=1, tmdbId=tmdb_id,
                originalTitle=title, releaseYear=year, reason="test", candidates=[],
            ),
        )
    monkeypatch.setattr(movie_librarian.MovieLibrarian, "research_movies",
                        lambda _, inputs: [researched[item] for item in inputs])
    tmdb.get_movie_candidate.side_effect = lambda tmdb_id, **_: next(
        {"tmdbId": identifier, "title": title, "originalTitle": title, "releaseYear": year}
        for title, year, identifier, _ in candidates if identifier == tmdb_id
    )
    tmdb.get_movie_credits.return_value = {"cast": [], "crew": []}
    tmdb.search_movie.side_effect = lambda title, year, **_: [
        {"tmdbId": tmdb_id, "title": name, "originalTitle": name, "releaseYear": release_year}
        for name, release_year, tmdb_id, _local_id in candidates if name == title and release_year == year
    ]
    metadata = {
        tmdb_id: {**recommendation_metadata(title, year, tmdb_id), "vote_average": 0}
        for title, year, tmdb_id, _ in candidates
    }
    tmdb.get_movie_bundle.side_effect = lambda tmdb_id: {"english": metadata[tmdb_id], "localized": metadata[tmdb_id]}
    payload = {
        "wish": " Фантастика ", "limit": 2, "useLibraryDnaProfile": False, "usePersonalPreferences": False,
        "references": [{"mediaType": "movie", "tmdbId": ORIGINAL, "relation": "similar", "note": "Атмосфера"}],
        "genres": {"required": [18], "preferred": [878]},
        "constraints": {"category": "movie", "yearFrom": 1888, "yearTo": 2200,
                        "country": "US", "originalLanguage": "en",
                        "ageRating": {"country": "US", "rating": "PG-13"}, "minTmdbRating": 0},
    }
    response = client.post(f"{RECOMMENDER}/recommend", json=payload)
    assert response.status_code == 200, response.text
    assert [movie["tmdbId"] for movie in response.json()["movies"]] == [438631]
    assert response.json()["shortfallReasons"] == ["Уже просмотрено — 1"]
    _, sent = brain.generate_json.call_args.args
    assert {movie["tmdbId"] for movie in sent["tasteProfile"]["doNotRecommend"]} == {TARGET, ORIGINAL, 157336}
    assert sent["currentRequest"]["genres"] == {"required": [18], "preferred": [878], "excluded": []}
    assert sent["currentRequest"]["constraints"]["minTmdbRating"] == 0
    assert sent["currentRequest"]["wish"] == "Фантастика"
    assert sent["referenceWorks"][0]["title"] == "Прибытие"
    assert {criterion["value"] for criterion in sent["wishCriteria"].values()} >= {
        "Обязательно: Драма", "Желательно: Фантастика", "Возрастной рейтинг: US · PG-13",
    }

    payload["constraints"]["allowPreviouslyWatched"] = True
    started = client.post(f"{RECOMMENDER}/recommend/jobs", json=payload)
    assert started.status_code == 202, started.text
    job = wait_recommendation_job(client, started.json())
    assert job["status"] == "completed", job
    assert {movie["tmdbId"] for movie in job["result"]["movies"]} == {ORIGINAL, 438631}
    _, sent = brain.generate_json.call_args.args
    assert sent["currentRequest"]["constraints"]["allowPreviouslyWatched"] is True
    assert "doNotRecommend" not in sent["tasteProfile"]
    tmdb.get_countries.assert_called_once()

    legacy = client.post(f"{RECOMMENDER}/recommend", json={
        "count": 2,
        "answers": [{"cardId": "constraints", "title": "Ограничения",
                     "values": ["Год выпуска от: 2000", "Продолжительность до: 90 минут", "Наличие на диске: да"]}],
    })
    assert legacy.status_code == 200, legacy.text
    _, sent = brain.generate_json.call_args.args
    assert sent["currentRequest"]["answers"][0]["values"] == ["Год выпуска от: 2000"]


def test_configurator_exclusions_are_validated_before_job_creation(movie_dna):
    client, brain, tmdb, make_brain, _ = movie_dna
    request = {
        "schemaVersion": 2,
        "emotional": {"wish": "Хочу уютное кино, без трагического финала."},
        "technical": {"searchScope": "library"},
    }
    response = client.post(f"{RECOMMENDER}/recommend/jobs", json=request)
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["exclusions"] == [{"source": "wish", "text": "без трагического финала"}]
    request["emotional"]["wish"] = "Без комедий"
    request["technical"]["genres"] = {"required": [35]}
    response = client.post(f"{RECOMMENDER}/recommend/jobs", json=request)
    assert response.status_code == 422
    assert "противоречит обязательному жанру" in response.json()["detail"]
    brain.generate_json.assert_not_called()
    make_brain.assert_not_called()
    tmdb.search_movie.assert_not_called()


def test_configurator_job_applies_catalog_scope_independently_of_model(movie_dna, monkeypatch):
    client, brain, tmdb, _, _ = movie_dna
    mock_recommendation_dictionaries(tmdb)
    works = {"Dune": 438631, "Outside": 999901, "Comedy": 999902, "Arrival": ORIGINAL}
    brain.generate_json.return_value = {"movies": [
        {"mediaType": "movie", "title": title, "releaseYear": 2016 if title == "Arrival" else 2021, "relevance": 85,
         "reason": "Подходит под пожелание."}
        for title in works
    ]}
    tmdb.search_movie.side_effect = lambda title, year, **_: [
        {"tmdbId": works[title], "title": title, "originalTitle": title, "releaseYear": year},
    ]
    metadata = {
        tmdb_id: recommendation_metadata(title, 2021, tmdb_id, genres=(35,) if title == "Comedy" else (18,))
        for title, tmdb_id in works.items()
    }
    tmdb.get_movie_bundle.side_effect = lambda tmdb_id: {"english": metadata[tmdb_id], "localized": metadata[tmdb_id]}
    request = {
        "schemaVersion": 2, "limit": 2,
        "emotional": {"wish": "Уют, без трагического финала, без комедий.", "intellectualLoad": 4},
        "technical": {"searchScope": "library", "usePersonalPreferences": True, "useLibraryDnaProfile": False},
        "acknowledgedTextExclusions": [{"source": "wish", "text": "без трагического финала"}],
    }
    started = client.post(f"{RECOMMENDER}/recommend/jobs", json=request, headers={"Idempotency-Key": "scoped"})
    assert started.status_code == 202, started.text
    job = wait_recommendation_job(client, started.json())
    assert job["status"] == "completed", job
    result = job["result"]
    assert [item["tmdbId"] for item in result["movies"]] == [438631]
    assert "Кандидат не подтверждён в личной библиотеке — 1" in result["shortfallReasons"]
    assert "Не подошли обязательные или исключённые жанры — 1" in result["shortfallReasons"]
    assert "Уже просмотрено — 1" in result["shortfallReasons"]
    _, sent = brain.generate_json.call_args.args
    assert sent["currentRequest"]["wish"] == "Уют"
    assert sent["currentRequest"]["moodSignals"] == {"intellectualLoad": 4}
    assert sent["currentRequest"]["genres"]["excluded"] == [35]
    assert "movieDNASignals" not in sent["tasteProfile"]
    assert "doNotRecommend" not in sent["tasteProfile"]
    seeded_ids = {item["tmdbId"] for item in sent["catalogCandidates"]}
    assert 438631 in seeded_ids
    assert not seeded_ids.intersection({ORIGINAL, 999901, 999902})
    session = client.app.state.recommendation_sessions.get(result["sessionId"])
    assert session["profile"]["doNotRecommend"]
    assert session["request_snapshots"]["original"]["emotional"]["wish"] == request["emotional"]["wish"]
    retried = client.post(f"{RECOMMENDER}/recommend/jobs", json=request, headers={"Idempotency-Key": "scoped"})
    assert retried.json()["jobId"] == started.json()["jobId"]
    brain.generate_json.assert_called_once()

    repository = client.app.state.movie_repository
    dune = repository.find_by_tmdb_id(438631)
    catalog_lookup = Mock(return_value=[{**dune, "availability": "available"}])
    list_movies = repository.list_movies
    monkeypatch.setattr(repository, "list_movies", lambda **kwargs: (
        catalog_lookup(**kwargs) if kwargs.get("availability") else list_movies(**kwargs)
    ))
    lookup = repository.find_by_tmdb_id
    monkeypatch.setattr(repository, "find_by_tmdb_id", lambda tmdb_id, **kwargs: (
        {**dune, "availability": "missing"} if tmdb_id == 438631 else lookup(tmdb_id, **kwargs)
    ))
    request["technical"]["availability"] = "on_disk"
    changed = client.post(f"{RECOMMENDER}/recommend", json=request)
    assert changed.status_code == 200, changed.text
    assert changed.json()["movies"] == []
    assert "Наличие на диске не соответствует запросу или не подтверждено — 1" in changed.json()["shortfallReasons"]
    catalog_lookup.assert_called_once_with(personal_library=True, availability="available")


def test_structured_recommendation_ranks_verified_movies_and_series_and_reports_shortfall(movie_dna, monkeypatch):
    client, brain, tmdb, _, _ = movie_dna
    mock_recommendation_dictionaries(tmdb)
    titles = [
        ("movie", "Dune", 438631), ("tv", "Northern Series", 438631),
        ("movie", "Missing Votes", 1024), ("movie", "Forbidden Genre", 1025),
        ("tv", "Ambiguous", 1026),
    ]
    brain.generate_json.return_value = {"movies": [
        {"mediaType": kind, "title": title, "releaseYear": 2021, "relevance": 70,
         "reason": "Подходит под тему запроса.",
         "wishMatches": {"1-0": [{"label": "Проверка обязательного жанра", "score": 0}]}}
        for kind, title, _ in titles
    ]}
    for media_type, search in [("movie", tmdb.search_movie), ("tv", tmdb.search_tv)]:
        def search_candidates(title, year, *, language, media_type=media_type):
            assert language == "en-US"
            matches = [
                {"tmdbId": tmdb_id, "title": name, "originalTitle": name, "releaseYear": year}
                for kind, name, tmdb_id in titles if kind == media_type and name == title
            ]
            return matches + ([{**matches[0], "tmdbId": 1027}] if title == "Ambiguous" else [])
        search.side_effect = search_candidates
    metadata = {
        tmdb_id: recommendation_metadata(title, 2021, tmdb_id, genres=genres)
        for (_kind, title, tmdb_id), genres in zip(
            (item for item in titles if item[0] == "movie"), [(18, 99), (18, 99), (18, 99, 27)],
        )
    }
    metadata[1024].update(vote_count=0, vote_average=9)
    tmdb.get_movie_bundle.side_effect = lambda tmdb_id: {"english": metadata[tmdb_id], "localized": metadata[tmdb_id]}
    tmdb.get_tv_recommendation_details.return_value = recommendation_metadata(
        "Northern Series", 2021, 438631, "tv", (18, 35, 99),
    )

    request = {
        "wish": "Про север.", "limit": 6, "usePersonalPreferences": False, "useLibraryDnaProfile": False,
        "genres": {"required": [18], "preferred": [35], "excluded": [27]},
        "constraints": {"category": "doc", "minTmdbRating": 0},
    }
    result = client.post(f"{RECOMMENDER}/recommend", json=request)
    assert result.status_code == 200, result.text
    movies = result.json()["movies"]
    assert [(item["mediaType"], item["tmdbId"]) for item in movies] == [("tv", 438631), ("movie", 438631)]
    assert movies[0]["suggestion"]["relevance"] > movies[1]["suggestion"]["relevance"]
    assert movies[0]["breakdown"]["preferredGenreBonus"] == 3
    assert movies[0]["work"]["title"] == "Northern Series"
    assert movies[0]["existingMovieId"] is None and not movies[0]["canRequestDownload"]
    assert movies[1]["existingMovieId"] == 3
    refused = client.post(f'{RECOMMENDER}/sessions/{result.json()["sessionId"]}/promote', json={
        "recommendationId": movies[0]["id"],
    })
    assert refused.status_code == 409
    assert result.json()["shortfallReasons"] == [
        "Модель предложила меньше вариантов — 1", "TMDB не подтвердил пользовательский рейтинг — 1",
        "Не подошли обязательные или исключённые жанры — 1", "Название или год не подтверждены однозначно в TMDB — 1",
    ]
    brain.generate_json.assert_called_once()
    brain.next_action.assert_not_called()
    assert brain.generate_json.call_args.args[1]["allowedMediaTypes"] == ["movie", "tv"]
    lookup = client.app.state.movie_repository.find_by_tmdb_id

    def on_disk(tmdb_id, **kwargs):
        movie = lookup(tmdb_id, **kwargs)
        return {**movie, "availability": "available"} if movie and tmdb_id == 438631 else movie

    monkeypatch.setattr(client.app.state.movie_repository, "find_by_tmdb_id", on_disk)
    changed = client.post(f"{RECOMMENDER}/recommend", json=request).json()["movies"]
    assert [(item["mediaType"], item["suggestion"]["relevance"]) for item in changed] == [
        (item["mediaType"], item["suggestion"]["relevance"]) for item in movies
    ]
    assert not changed[1]["canRequestDownload"]
    assert client.patch("/api/movies/3/user-data", json={"watched": True}).status_code == 200
    watched = client.post(f"{RECOMMENDER}/recommend", json=request).json()
    assert [item["mediaType"] for item in watched["movies"]] == ["tv"]
    assert "Уже просмотрено — 1" in watched["shortfallReasons"]

    started = client.post(f"{RECOMMENDER}/recommend/jobs", json={
        "limit": 5, "constraints": {"category": "tv", "ageRating": {"country": "US", "rating": "TV-14"}},
    })
    assert started.status_code == 202, started.text
    job = wait_recommendation_job(client, started.json())
    assert job["status"] == "completed", job
    assert [item["mediaType"] for item in job["result"]["movies"]] == ["tv"]
    assert brain.generate_json.call_args.args[1]["allowedMediaTypes"] == ["tv"]


@pytest.mark.parametrize(("fail_winner", "limit"), [(False, 2), (True, 2), (True, 3)])
def test_structured_finishes_selection_before_enriching_in_rank_order(movie_dna, monkeypatch, fail_winner, limit):
    client, brain, tmdb, _, _ = movie_dna
    mock_recommendation_dictionaries(tmdb)
    suggestions = [("First", 9101, 60), ("Winner", 9102, 95), ("Excluded", 9103, 99), ("Reserve", 9104, 50)]
    brain.generate_json.return_value = {"movies": [
        {"mediaType": "movie", "title": title, "releaseYear": 2021, "relevance": score,
         "reason": "Подходит под тему запроса."} for title, _, score in suggestions
    ]}
    events = []
    by_title = {title: tmdb_id for title, tmdb_id, _ in suggestions}

    def search(title, year, *, language):
        events.append(("search", by_title[title]))
        return [{"tmdbId": by_title[title], "title": title, "originalTitle": title, "releaseYear": year}]

    def bundle(tmdb_id):
        title = next(title for title, key, _ in suggestions if key == tmdb_id)
        data = recommendation_metadata(title, 2021, tmdb_id, genres=(27,) if tmdb_id == 9103 else (18,))
        return {"english": data, "localized": data}

    original = movie_librarian.MovieLibrarian.prepare_identified_movie

    def prepare(librarian, identification, *, bundle):
        events.append(("enrich", identification.tmdb_id))
        if fail_winner and identification.tmdb_id == 9102:
            raise MovieCardBuilderError("test")
        return original(librarian, identification, bundle=bundle)

    tmdb.search_movie.side_effect = search
    tmdb.get_movie_bundle.side_effect = bundle
    monkeypatch.setattr(movie_librarian.MovieLibrarian, "prepare_identified_movie", prepare)
    response = client.post(f"{RECOMMENDER}/recommend", json={
        "wish": "Драма", "limit": limit, "genres": {"excluded": [27]},
        "usePersonalPreferences": False, "useLibraryDnaProfile": False,
    })
    assert response.status_code == 200, response.text
    expected_events = [("search", key) for _, key, _ in suggestions] + [("enrich", 9102), ("enrich", 9101)]
    if fail_winner:
        expected_events.append(("enrich", 9104))
    assert events == expected_events
    assert [movie["tmdbId"] for movie in response.json()["movies"]] == (
        [9101, 9104] if fail_winner else [9102, 9101]
    )
    if limit == 3:
        assert "Не удалось собрать полную карточку фильма — 1" in response.json()["shortfallReasons"]
    else:
        assert response.json()["shortfallReasons"] == []
    assert brain.generate_json.call_args.args[1]["requestedCount"] == 2 * limit
    brain.generate_json.assert_called_once()


def test_recommendation_job_keys_reuse_requests_and_allow_explicit_retry(movie_dna):
    client, brain, _, make_brain, _ = movie_dna
    path = f"{RECOMMENDER}/recommend/jobs"
    started = Event()
    release = Event()

    def complete(*_args, **_kwargs):
        started.set()
        assert release.wait(3)
        return {"movies": []}

    brain.generate_json.side_effect = complete
    payload = {"wish": "Тихий детектив"}
    headers = {"Idempotency-Key": "attempt-1"}
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            requests = [pool.submit(client.post, path, json=payload, headers=headers) for _ in range(2)]
            first, duplicate = [request.result(timeout=3) for request in requests]
        assert first.status_code == duplicate.status_code == 202
        assert first.json()["jobId"] == duplicate.json()["jobId"]
        assert started.wait(2)
        assert client.post(path, json={"wish": "Другой запрос"}, headers=headers).status_code == 409
        legacy_keyless = client.post(path, json=payload)
        assert legacy_keyless.json()["jobId"] == first.json()["jobId"]
    finally:
        release.set()
    assert wait_recommendation_job(client, first.json())["status"] == "completed"
    make_brain.side_effect = GeminiConfigurationError("Клиент временно недоступен")
    assert client.post(path, json=payload, headers=headers).json()["jobId"] == first.json()["jobId"]
    make_brain.side_effect = None
    brain.generate_json.assert_called_once()

    brain.generate_json.side_effect = GeminiAPIError("Ошибка тестовой модели")
    failed_headers = {"Idempotency-Key": "attempt-2"}
    failed = client.post(path, json=payload, headers=failed_headers)
    assert wait_recommendation_job(client, failed.json())["status"] == "failed"
    assert client.post(path, json=payload, headers=failed_headers).json()["status"] == "failed"
    assert brain.generate_json.call_count == 2

    brain.generate_json.side_effect = None
    brain.generate_json.return_value = {"movies": []}
    retried = client.post(path, json=payload, headers={"Idempotency-Key": "attempt-3"})
    assert retried.json()["jobId"] != failed.json()["jobId"]
    assert wait_recommendation_job(client, retried.json())["status"] == "completed"
    assert brain.generate_json.call_count == 3


def test_structured_job_keeps_valid_candidates_from_partially_invalid_model_response(movie_dna):
    client, brain, tmdb, make_brain, _ = movie_dna
    tmdb.search_movie.side_effect = None
    tmdb.search_movie.return_value = [
        {"tmdbId": 438631, "title": "Dune", "originalTitle": "Dune", "releaseYear": 2021},
    ]
    metadata = recommendation_metadata("Dune", 2021, 438631)
    tmdb.get_movie_bundle.return_value = {"english": metadata, "localized": metadata}
    brain.generate_json.return_value = {
        "movies": [
            {
                "title": "Dune", "release_year": 2021, "relevance": 81.5,
                "reason": "Похоже на ваш запрос. " * 20, "wishMatches": {"0-0": None},
                "extraField": True,
            },
            {"title": "Missing score", "reason": "Неполная рекомендация"},
            None,
        ],
        "featureLabels": "Некорректные необязательные подписи",
        "comment": "Служебный комментарий",
    }

    started = client.post(f"{RECOMMENDER}/recommend/jobs", json={
        "wish": "Фантастика", "limit": 4, "constraints": {"category": "movie"},
    })
    assert started.status_code == 202, started.text
    job = wait_recommendation_job(client, started.json())
    assert job["status"] == "completed", job
    assert make_brain.call_args_list == [
        call(),
        call(),
        call(),
    ]
    result = job["result"]
    assert [movie["tmdbId"] for movie in result["movies"]] == [438631]
    suggestion = result["movies"][0]["suggestion"]
    assert suggestion["relevance"] == 82 and len(suggestion["reason"]) <= 240
    assert result["shortfallReasons"] == [
        "Модель предложила меньше вариантов — 1",
        "В ответе модели были некорректные записи — 2",
    ]
    brain.generate_json.assert_called_once()
    assert "wishMatches" not in brain.generate_json.call_args.args[0]
    tmdb.search_movie.assert_called_once()


def test_structured_job_reports_missing_list_without_retrying_model(movie_dna):
    client, brain, tmdb, _, _ = movie_dna
    brain.generate_json.return_value = {"movies": None}
    started = client.post(f"{RECOMMENDER}/recommend/jobs", json={"wish": "Фантастика"})
    assert started.status_code == 202, started.text
    job = wait_recommendation_job(client, started.json())
    assert job["status"] == "failed"
    assert job["error"] == "Модель вернула ответ без списка произведений."
    brain.generate_json.assert_called_once()
    tmdb.search_movie.assert_not_called()


def test_insufficient_donors_are_cached_without_fabricating_tags(movie_dna):
    client, brain, tmdb, _, _ = movie_dna
    tmdb.search_movie.side_effect = lambda title, year: (
        [candidate(101, title)] if title == "Film A" else []
    )

    result = client.post(f"{BASE}/{TARGET}/estimate").json()

    assert result["status"] == "insufficient_analogs"
    assert result["source"] is None
    assert result["donor_count"] == 1
    assert result["tags"] == []
    assert result["analogs"][2]["status"] == "tmdb_not_found"
    assert client.post(f"{BASE}/{TARGET}/estimate").json() == result
    brain.generate_text.assert_called_once()


def test_invalid_model_result_releases_claim_and_allows_retry(movie_dna):
    client, brain, tmdb, _, _ = movie_dna
    valid = brain.generate_text.return_value
    wrong_target = json.dumps({**json.loads(valid), "target_tmdb_id": ORIGINAL})
    brain.generate_text.side_effect = [wrong_target, valid]

    assert client.post(f"{BASE}/{TARGET}/estimate").status_code == 502
    tmdb.search_movie.assert_not_called()
    assert client.get(f"{BASE}/{TARGET}").json()["status"] == "no_tmdb_mapping"
    assert client.post(f"{BASE}/{TARGET}/estimate").json()["source"] == "estimated"
    assert brain.generate_text.call_count == 2


def test_truncated_response_uses_complete_analogs_and_saves_their_statuses(movie_dna):
    client, brain, tmdb, _, _ = movie_dna
    titles = ["Clue", "Murder by Death", "The Last of Sheila", "Gosford Park"]
    brain.generate_text.return_value = """{
        "target_tmdb_id": 335984,
        "analogs": [
            {"title": "Clue", "year": 1985},
            {"title": "Murder by Death", "year": 1976},
            {"title": "The Last of Sheila", "year": 1973},
            {"title": "Gosford Park", "year": 2001},
            {
    """
    tmdb.search_movie.side_effect = lambda title, year: [
        {**candidate([101, 102, 103, ORIGINAL][titles.index(title)], title), "releaseYear": year},
    ]

    response = client.post(f"{BASE}/{TARGET}/estimate")

    assert response.status_code == 200
    result = response.json()
    assert result["source"] == "estimated"
    assert result["selection_status"] == "partial"
    assert result["donor_count"] == 4
    assert [item["title"] for item in result["analogs"]] == titles
    assert all(item["status"] == "accepted" for item in result["analogs"])
    assert client.get(f"{BASE}/{TARGET}").json() == result
    brain.generate_text.assert_called_once()
    assert tmdb.search_movie.call_count == 4


@pytest.mark.parametrize("fragment", ['[{"title":', '[{"title": "A"}, broken'])
def test_unusable_model_output_returns_error_without_searching(movie_dna, fragment):
    client, brain, tmdb, _, _ = movie_dna
    brain.generate_text.return_value = f'{{"target_tmdb_id": {TARGET}, "analogs": {fragment}'

    assert client.post(f"{BASE}/{TARGET}/estimate").status_code == 502
    assert client.get(f"{BASE}/{TARGET}").json()["status"] == "no_tmdb_mapping"
    brain.generate_text.assert_called_once()
    tmdb.search_movie.assert_not_called()


def test_active_claim_blocks_second_estimate_and_expired_claim_can_be_replaced(movie_dna):
    client, _, _, make_brain, index = movie_dna
    repository = MovieDNARepository(client.app.state.movie_repository.database)
    version = MovieDNAService(index, repository).algorithm_version
    key = (TARGET, "demo", version)
    first = repository.claim(*key)
    assert first

    assert repository.claim(*key) is None
    assert client.post(f"{BASE}/{TARGET}/estimate").json()["status"] == "in_progress"
    make_brain.assert_not_called()

    with closing(repository.database.connect()) as connection, connection:
        connection.execute("UPDATE movie_dna_estimates SET claim_until = 0")
    second = repository.claim(*key)
    assert second and second != first
    repository.release(*key, first)
    assert repository.get(*key)["status"] == "in_progress"
import json
