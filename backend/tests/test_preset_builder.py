import json
from contextlib import closing
from copy import deepcopy
from threading import Event
from time import monotonic, sleep
from unittest.mock import Mock

from fastapi.testclient import TestClient

from app.agents.preset_builder import PROMPT_VERSION, PresetBuilder
from app.clients.gemini import GEMINI_MODEL, GeminiAPIError, GeminiClient
from app.database import MovieDatabase
from app.main import create_app
from app.repositories.movies import MovieRepository
from app.repositories.recommendation_presets import RecommendationPresetRepository
from app.schemas.recommendations import ScopedPresetCreate
from app.services.preset_builder_jobs import PresetBuilderJobs
from tests.test_preset_builder_jobs import read_rows, seed_works


def draft(tmdb_id=1, *, name="Драма с подтекстом", subgenre="Камерная драма"):
    identity = {"mediaType": "movie", "tmdbId": tmdb_id}
    return {
        "schemaVersion": 2,
        "name": name,
        "description": "Камерные истории",
        "rationale": "Есть опора в просмотренных драмах",
        "evidence": [identity],
        "settings": {
            "references": [{**identity, "relation": "similar"}], "categories": ["movie"],
            "genres": {"preferred": [18]}, "subgenres": [subgenre],
        },
    }


def setup_library(tmp_path, *, watched=(1,), unwatched=()):
    database = MovieDatabase(tmp_path / "movies.db")
    database.initialize()
    seed_works(database, watched, watched=True)
    seed_works(database, unwatched)
    with closing(database.connect()) as connection, connection:
        connection.execute("INSERT INTO genres (id, canonical_name, display_name, tmdb_id) VALUES (1, 'Drama', 'Драма', 18)")
        connection.executemany("INSERT INTO movie_genres (movie_id, genre_id) VALUES (?, 1)",
                               [(movie_id,) for movie_id in (*watched, *unwatched)])
    return database


def mark(database, ids):
    movies = MovieRepository(database)
    for movie_id in ids:
        movies.update_user_data(movie_id, {"watched": True}, watch_source="manual")


def history(database):
    with closing(database.connect()) as connection:
        return [dict(row) for row in connection.execute("SELECT * FROM preset_builder_collection_history ORDER BY rowid")]


def test_builder_salvages_valid_presets_and_uses_factual_dna_and_metadata(tmp_path):
    database = setup_library(tmp_path, watched=(1, 2))
    with closing(database.connect()) as connection, connection:
        connection.execute("UPDATE movie_user_data SET personal_rating = 5 WHERE movie_id = 1")
        connection.execute("UPDATE movie_sources SET source_url = replace(source_url, '/movie/', '/tv/') WHERE movie_id = 2")
        connection.execute(
            """INSERT INTO movie_credits (movie_id, canonical_name, display_name, credit_type)
               VALUES (1, 'Fixture Director', 'Режиссёр', 'director')""",
        )
    original = draft()
    duplicate = draft(1, name="Похожий вариант", subgenre="КАМЕРНАЯ, ДРАМА!")
    unknown = draft(999, subgenre="Выдуманный аналог")
    wrong_genre = draft(1, subgenre="Неверный жанр")
    wrong_genre["settings"]["genres"]["preferred"] = [999]
    wrong_category = draft(1, subgenre="Неверная категория")
    wrong_category["settings"]["categories"] = ["tv"]
    hard = draft(1, subgenre="Запрет")
    hard["settings"]["genres"]["excluded"] = [35]
    hard_text = draft(1, subgenre="Запрет текстом")
    hard_text["settings"]["constraints"] = {"note": "Без комедии"}
    hard_tag = draft(1, subgenre="Запрет тегом")
    hard_tag["settings"]["constraints"] = {"tagIds": ["exclude.tragic"]}
    fabricated = deepcopy(original)
    fabricated["settings"]["movieDNA"] = {"optimism": 10}
    brain = Mock()
    brain.generate_json.return_value = {"presets": [
        None, unknown, wrong_genre, wrong_category, hard, hard_text, hard_tag, fabricated, original, duplicate,
    ]}
    dna = Mock()
    dna.get.return_value = {
        "status": "found", "source": "estimated", "dataset_version": "fixture", "algorithm_version": "estimate-v1",
        "donor_count": 3, "tags": [{"tag_id": 7, "name": "warmth", "relevance": 0.85}],
    }
    repository = RecommendationPresetRepository(database, 1)
    user = repository.create(ScopedPresetCreate(name=original["name"], preset={"kind": "technical", "settings": {}}))
    jobs = PresetBuilderJobs(database, minimum_watched=1)
    jobs.run_once(PresetBuilder(database, create_brain=lambda: brain, movie_dna=dna))
    [published] = repository.list_ai()
    [generation] = read_rows(database, "preset_builder_jobs")
    assert published.name == user.name and published.id != user.id
    assert published.generation_id == generation["id"] and generation["status"] == "succeeded"
    assert published.ai_details.evidence[0].tmdb_id == 1
    assert published.preset.settings.genres.preferred == [18]
    assert not published.preset.settings.use_personal_preferences
    [version] = history(database)
    assert version["model_version"] == GEMINI_MODEL and version["prompt_version"] == PROMPT_VERSION
    assert json.loads(version["presets_json"])[0]["id"] == str(published.id)
    payload = brain.generate_json.call_args.args[1]
    assert "private" not in json.dumps(payload)
    assert [item["personalRating"] for item in payload["watched"]] == [5, None]
    assert payload["watched"][0]["movieDNA"]["source"] == "estimated"
    assert payload["watched"][0]["movieDNA"]["availableTagCount"] == 1
    assert payload["watched"][0]["directors"] == ["Fixture Director"]
    assert payload["watched"][1]["movieDNA"]["status"] == "unsupported_media_type"
    assert payload["dnaCoverage"] == {"withGenome": 1, "total": 2}
    dna.get.assert_called_once_with(1)


def test_publication_versions_history_and_retries_keep_prior_collection(tmp_path):
    database = setup_library(tmp_path, unwatched=tuple(range(2, 17)))
    repository = RecommendationPresetRepository(database, 1)
    now = 1000
    jobs = PresetBuilderJobs(database, minimum_watched=1, clock=lambda: now)
    brain = Mock()
    brain.generate_json.return_value = {"presets": [draft(), draft(name="Семья", subgenre="Семейная драма")]}
    dna = Mock()
    dna.get.return_value = {"status": "no_original_genome"}
    builder = PresetBuilder(database, create_brain=lambda: brain, movie_dna=dna)
    jobs.run_once(builder)
    initial = {preset.name: preset for preset in repository.list_ai()}
    original = initial["Драма с подтекстом"]
    copy = repository.create(ScopedPresetCreate(name="Личная копия", preset=original.preset))

    mark(database, range(2, 7))
    brain.generate_json.return_value = {"presets": [draft(999)]}
    jobs.run_once(builder)
    assert {item.id for item in repository.list_ai()} == {item.id for item in initial.values()}
    assert len(history(database)) == 1
    assert [job["status"] for job in read_rows(database, "preset_builder_jobs")] == ["succeeded", "queued"]

    now += 30
    brain.generate_json.side_effect = GeminiAPIError("test timeout")
    jobs.run_once(builder)
    assert {item.id for item in repository.list_ai()} == {item.id for item in initial.values()}
    assert read_rows(database, "preset_builder_jobs")[-1]["last_error"] == "GeminiAPIError"
    assert len(history(database)) == 1

    def response_during_more_watches(*_args, **_kwargs):
        mark(database, range(7, 12))
        return {"presets": [draft(2, name="Камерные драмы")]}

    now += 60
    brain.generate_json.side_effect = response_during_more_watches
    jobs.run_once(builder)
    [updated] = repository.list_ai()
    assert updated.id == original.id and updated.version == 2
    assert updated.preset.settings.references[0].tmdb_id == 2
    assert initial["Семья"].id not in {item.id for item in repository.list(scoped=True)}
    assert len(history(database)) == 2
    assert len(json.loads(history(database)[0]["presets_json"])) == 2
    assert any(item == copy for item in repository.list(scoped=True))
    assert len(brain.generate_json.call_args.args[1]["previousPresets"]) == 2

    brain.generate_json.side_effect = None
    brain.generate_json.return_value = {"presets": [draft(2, name="Камерные драмы")]}
    jobs.run_once(builder)
    [reused] = repository.list_ai()
    assert reused.id == updated.id and reused.version == 2
    rows = read_rows(database, "preset_builder_jobs")
    assert [event["tmdbId"] for event in json.loads(rows[-1]["snapshot_json"])["watchEvents"]] == list(range(7, 12))
    assert rows[-1]["status"] == "succeeded"

    mark(database, range(12, 17))
    brain.generate_json.return_value = {"presets": [draft(3, name="Новая тема", subgenre="Городская драма")]}
    with closing(database.connect()) as connection, connection:
        connection.executescript("""
            CREATE TRIGGER reject_ai_history BEFORE INSERT ON preset_builder_collection_history
            BEGIN SELECT RAISE(ABORT, 'history failed'); END;
        """)
    jobs.run_once(builder)
    assert repository.list_ai() == [reused]
    assert len(history(database)) == 3
    assert read_rows(database, "preset_builder_jobs")[-1]["status"] == "queued"


def test_startup_checks_credentials_and_runs_queued_generation_with_fake_provider(tmp_path, monkeypatch):
    database = setup_library(tmp_path)
    monkeypatch.setenv("CINELIBRARY_PRESET_MIN_WATCHED", "1")
    monkeypatch.delenv("CINELIBRARY_PRESET_BUILDER", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "test-only")
    generated = Event()

    def generate(*_args, **_kwargs):
        generated.set()
        return {"presets": [draft()]}

    brain = Mock(generate_json=Mock(side_effect=generate))
    monkeypatch.setattr(GeminiClient, "from_environment", lambda: brain)
    monkeypatch.setattr("app.services.movie_dna.MovieDNAService.get", lambda *_: {"status": "no_original_genome"})
    app = create_app(database.path)
    with TestClient(app) as client:
        [waiting] = read_rows(database, "preset_builder_jobs")
        assert waiting["attempts"] == 0 and waiting["status"] == "queued"
        brain.generate_json.assert_not_called()
        monkeypatch.delenv("GEMINI_API_KEY")
        monkeypatch.setenv("CINELIBRARY_PRESET_BUILDER", "1")
        assert not PresetBuilder.ready()
        monkeypatch.setenv("GEMINI_API_KEY", "test-only")
        app.state.preset_builder_jobs.wake()
        assert generated.wait(5)
        deadline = monotonic() + 5
        while not history(database) and monotonic() < deadline:
            sleep(0.01)
        response = client.get("/api/agents/movie-recommender/configurator-presets", params={"include_ai": True})
        [published] = response.json()
        assert published["origin"] == "ai" and published["aiDetails"]["description"] == "Камерные истории"
        brain.generate_json.assert_called_once()


def test_evidence_removed_while_generating_does_not_replace_previous_presets(tmp_path):
    database = setup_library(tmp_path, unwatched=tuple(range(2, 7)))
    brain = Mock()
    brain.generate_json.return_value = {"presets": [draft()]}
    dna = Mock()
    dna.get.return_value = {"status": "no_original_genome"}
    jobs = PresetBuilderJobs(database, minimum_watched=1)
    builder = PresetBuilder(database, create_brain=lambda: brain, movie_dna=dna)
    jobs.run_once(builder)
    repository = RecommendationPresetRepository(database, 1)
    previous = repository.list_ai()
    mark(database, range(2, 7))

    def remove_evidence(*_args, **_kwargs):
        MovieRepository(database).update_user_data(2, {"watched": False}, watch_source="manual")
        return {"presets": [draft(2)]}

    brain.generate_json.side_effect = remove_evidence
    jobs.run_once(builder)
    assert repository.list_ai() == previous and len(history(database)) == 1
    assert read_rows(database, "preset_builder_jobs")[-1]["last_error"] == "NoUsableAIPresets"


def test_next_five_fresh_watches_can_recover_after_terminal_error(tmp_path):
    database = setup_library(tmp_path, unwatched=tuple(range(2, 12)))
    now = 1000
    jobs = PresetBuilderJobs(database, minimum_watched=1, clock=lambda: now)
    brain = Mock()
    brain.generate_json.return_value = {"presets": [draft()]}
    dna = Mock()
    dna.get.return_value = {"status": "no_original_genome"}
    builder = PresetBuilder(database, create_brain=lambda: brain, movie_dna=dna)
    jobs.run_once(builder)
    mark(database, range(2, 7))
    brain.generate_json.return_value = {"presets": []}
    for delay in (0, 30, 60):
        now += delay
        jobs.run_once(builder)
    failed = read_rows(database, "preset_builder_jobs")[-1]
    assert failed["status"] == "failed"
    mark(database, range(7, 11))
    assert jobs.schedule() is None
    mark(database, [11])
    newly_queued = jobs.schedule()
    assert newly_queued and not jobs.retry_failed(failed["id"])
    [first, refused, pending] = read_rows(database, "preset_builder_jobs")
    assert first["status"] == "succeeded" and refused["status"] == "failed"
    assert [event["tmdbId"] for event in json.loads(pending["snapshot_json"])["watchEvents"]] == list(range(2, 12))
