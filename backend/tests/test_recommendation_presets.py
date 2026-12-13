import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from shutil import copyfile

from fastapi.testclient import TestClient
import pytest

from app import database as database_module
from app.database import MovieDatabase, SQL_DIR
from app.main import create_app
from app.repositories.recommendation_presets import DuplicatePresetNameError, RecommendationPresetRepository
from app.schemas.recommendations import RecommendationPresetCreate


PRESETS = "/api/agents/movie-recommender/presets"
CONFIGURATOR_PRESETS = "/api/agents/movie-recommender/configurator-presets"


def test_mood_preset_upgrades_and_persists_full_v3_scale(tmp_path):
    path = tmp_path / "movies.db"
    preset = {"kind": "emotional", "scaleVersion": 3, "settings": {
        "emotionalLoad": 0, "intellectualLoad": 7, "humorAmount": 10, "optimism": None,
        "selections": {"atmosphere": ["Тёплая"], "unwanted": ["Тревога"]},
    }}
    with TestClient(create_app(path)) as client:
        old = client.post(CONFIGURATOR_PRESETS, json={"name": "Старый", "preset": {
            "kind": "emotional", "settings": {"emotionalLoad": 1},
        }}).json()
        old_url = f"{CONFIGURATOR_PRESETS}/{old['id']}"
        assert old["schemaVersion"] == 2
        assert old["preset"]["settings"]["emotionalLoad"] == 1
        response = client.patch(old_url, json={"name": "Старый", "preset": preset})
        assert response.status_code == 200, response.text
        assert response.json()["schemaVersion"] == 3
        created = client.post(CONFIGURATOR_PRESETS, json={"name": "Новый", "preset": preset})
        assert created.status_code == 201, created.text
        assert created.json()["schemaVersion"] == 3

    with TestClient(create_app(path)) as client:
        items = client.get(CONFIGURATOR_PRESETS).json()
        assert len(items) == 2
        for item in items:
            settings = item["preset"]["settings"]
            assert item["preset"]["scaleVersion"] == 3
            assert [settings[key] for key in ("emotionalLoad", "intellectualLoad", "humorAmount", "optimism")] == [0, 7, 10, None]
            assert settings["selections"]["unwanted"] == ["Тревога"]
        assert client.patch(old_url, json={"name": "Новое имя"}).status_code == 200
        assert client.delete(old_url).status_code == 204


def test_configurator_presets_preserve_legacy_snapshot_and_isolate_new_kinds(tmp_path, monkeypatch):
    path = tmp_path / "movies.db"
    previous_sql = tmp_path / "schema_020"
    previous_sql.mkdir()
    for migration in SQL_DIR.glob("[0-9][0-9][0-9]_*.sql"):
        if int(migration.name.split("_", 1)[0]) <= 20:
            copyfile(migration, previous_sql / migration.name)
    original = '{"tagIds":["mood.cozy","exclude.tragic","old.tag"],"yearFrom":2000,"oldField":{"note":"Original"}}'
    legacy_id = "b167b2ed-309f-4970-bea6-6d7439394149"
    database = MovieDatabase(path)
    with monkeypatch.context() as scoped:
        scoped.setattr(database_module, "SQL_DIR", previous_sql)
        database.initialize()
        with closing(database.connect()) as connection, connection:
            connection.execute(
                "INSERT INTO recommendation_presets VALUES (?, 1, 'Смешанный', 'смешанный', 1, ?)",
                (legacy_id, original),
            )

    database.initialize()
    database.initialize()
    with TestClient(create_app(path)) as client:
        [legacy] = client.get(PRESETS).json()
        assert legacy["staleTagIds"] == ["old.tag"]
        assert legacy["staleFields"] == ["oldField"]
        migrated = {item["preset"]["kind"]: item for item in client.get(CONFIGURATOR_PRESETS).json()}
        assert set(migrated) == {"emotional", "technical"}
        assert all(item["origin"] == "user" and item["legacySourceId"] == legacy_id for item in migrated.values())
        assert migrated["emotional"]["preset"]["settings"]["tagIds"] == ["mood.cozy"]
        assert migrated["technical"]["preset"]["settings"]["constraints"]["tagIds"] == ["exclude.tragic"]
        assert migrated["technical"]["preset"]["settings"]["constraints"]["yearFrom"] == 2000
        assert migrated["technical"]["staleTagIds"] == ["old.tag"]
        assert migrated["technical"]["staleFields"] == ["oldField"]
        mood_payload = {"kind": "emotional", "settings": {"wish": "Уют", "tagIds": ["mood.cozy"]}}
        tech_payload = {"kind": "technical", "settings": {"constraints": {"yearFrom": 2000}}}
        mood = client.post(CONFIGURATOR_PRESETS, json={"name": "Настроение", "preset": mood_payload})
        tech = client.post(CONFIGURATOR_PRESETS, json={"name": "Предпочтение", "preset": tech_payload})
        assert mood.status_code == tech.status_code == 201, (mood.text, tech.text)
        mood_path = f"{CONFIGURATOR_PRESETS}/{mood.json()['id']}"
        assert client.patch(mood_path, json={"name": "Кино", "preset": tech_payload}).status_code == 404
        assert client.patch(mood_path, json={"name": "Кино"}).json()["name"] == "Кино"
        assert len(client.get(CONFIGURATOR_PRESETS).json()) == 4
        mood_presets = client.get(CONFIGURATOR_PRESETS, params={"kind": "emotional"}).json()
        assert {item["id"] for item in mood_presets} == {mood.json()["id"], migrated["emotional"]["id"]}
        assert client.get(PRESETS).json() == [legacy]
        assert client.delete(f"{CONFIGURATOR_PRESETS}/{legacy_id}").status_code == 404
        assert client.delete(mood_path).status_code == 204
        deleted_id = migrated["emotional"]["id"]
        assert client.delete(f"{CONFIGURATOR_PRESETS}/{deleted_id}").status_code == 204
    with TestClient(create_app(path)) as client:
        assert deleted_id not in {item["id"] for item in client.get(CONFIGURATOR_PRESETS).json()}
    with closing(database.connect()) as connection:
        assert connection.execute(
            "SELECT constraints_json, kind FROM recommendation_presets WHERE id = ?", (legacy_id,),
        ).fetchone()[:] == (original, "legacy")
        assert connection.execute(
            "SELECT constraints_json FROM recommendation_preset_legacy_archive WHERE id = ?", (legacy_id,),
        ).fetchone()[0] == original
    assert len(list(tmp_path.glob("movies.db.pre-021-*.bak"))) == 1
    [metadata_backup] = tmp_path.glob("movies.db.pre-023-*.bak")
    with closing(MovieDatabase(metadata_backup).connect()) as connection:
        assert not MovieDatabase._migration_applied(connection, 23)
        assert connection.execute("SELECT constraints_json FROM recommendation_presets WHERE id = ?", (legacy_id,)).fetchone()[0] == original


def test_ai_preset_is_read_only_and_user_copy_has_its_own_version(tmp_path):
    database = MovieDatabase(tmp_path / "movies.db")
    app = create_app(database.path)
    ai_id = "08d6161e-e4fd-4d7d-8b8c-ad6194102a8a"
    source = '{"subgenres":["Сатирическая комедия"],"categories":["tv"]}'
    with TestClient(app) as client:
        with closing(database.connect()) as connection, connection:
            connection.execute(
                """INSERT INTO recommendation_presets
                   (id, owner_id, name, name_key, schema_version, constraints_json, kind, origin,
                    version, created_at, updated_at)
                   VALUES (?, 1, 'AI подборка', 'ai подборка', 2, ?, 'technical', 'ai', 4,
                           '2026-12-12T12:00:00Z', '2026-12-12T12:01:00Z')""", (ai_id, source),
            )
        assert client.get(CONFIGURATOR_PRESETS).json() == []
        [ai_preset] = client.get(CONFIGURATOR_PRESETS, params={"include_ai": True}).json()
        assert ai_preset["origin"] == "ai" and ai_preset["version"] == 4
        assert client.patch(f"{CONFIGURATOR_PRESETS}/{ai_id}", json={"name": "Правка"}).status_code == 404
        assert client.delete(f"{CONFIGURATOR_PRESETS}/{ai_id}").status_code == 404
        copy_payload = {"name": "Личная копия", "preset": ai_preset["preset"]}
        assert client.post(CONFIGURATOR_PRESETS, json={**copy_payload, "origin": "ai"}).status_code == 422
        response = client.post(CONFIGURATOR_PRESETS, json=copy_payload)
        assert response.status_code == 201, response.text
        copy = response.json()
        assert copy["origin"] == "user" and copy["version"] == 1 and copy["id"] != ai_id
        assert copy["preset"] == ai_preset["preset"]
        copy_url = f"{CONFIGURATOR_PRESETS}/{copy['id']}"
        updated = client.patch(copy_url, json={"name": "Личная копия", "preset": {
            "kind": "technical", "settings": {"subgenres": ["Камерная сатира"]},
        }}).json()
        assert updated["version"] == 2 and updated["createdAt"] == copy["createdAt"]
        assert updated["preset"]["settings"]["subgenres"] == ["Камерная сатира"]
    with TestClient(create_app(database.path)) as client:
        assert client.get(CONFIGURATOR_PRESETS).json() == [updated]
        by_id = {item["id"]: item for item in client.get(CONFIGURATOR_PRESETS, params={"include_ai": True}).json()}
        assert by_id == {ai_id: ai_preset, copy["id"]: updated}


def test_legacy_split_rolls_back_and_can_resume_after_insert_failure(tmp_path):
    database = MovieDatabase(tmp_path / "movies.db")
    database.initialize()
    repository = RecommendationPresetRepository(database, 1)
    source = repository.create(RecommendationPresetCreate(
        name="Смешанный", constraints={"tagIds": ["mood.cozy"], "yearFrom": 2000},
    ))
    with closing(database.connect()) as connection, connection:
        connection.executescript("""
            CREATE TRIGGER reject_split BEFORE INSERT ON recommendation_presets WHEN NEW.kind = 'technical'
            BEGIN SELECT RAISE(ABORT, 'test split error'); END;
        """)
    with pytest.raises(sqlite3.IntegrityError, match="test split error"):
        database.initialize()
    with closing(database.connect()) as connection, connection:
        assert connection.execute("SELECT COUNT(*) FROM recommendation_preset_legacy_archive").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM recommendation_presets").fetchone()[0] == 1
        connection.execute("DROP TRIGGER reject_split")
    database.initialize()
    database.initialize()
    migrated = repository.list(scoped=True)
    assert {item.preset.kind for item in migrated} == {"emotional", "technical"}
    assert len(migrated) == 2 and all(item.legacy_source_id == source.id for item in migrated)


def test_builtin_recipes_validate_and_can_be_saved_as_independent_presets(tmp_path):
    with TestClient(create_app(tmp_path / "movies.db")) as client:
        dictionary = client.get("/api/agents/movie-recommender/constraint-tags").json()
        builtins = dictionary["builtinPresets"]
        assert len({item["id"] for item in builtins}) == len(builtins) == 9
        assert client.get(PRESETS).json() == []
        assert client.patch(f'{PRESETS}/{builtins[0]["id"]}', json={"name": "Другое имя"}).status_code == 422
        for template in builtins:
            name = f'Копия — {template["name"]}'
            assert template["constraints"]["tagIds"]
            response = client.post(PRESETS, json={"name": name, "constraints": template["constraints"]})
            assert response.status_code == 201, response.text
            assert response.json()["constraints"] == template["constraints"]
        assert client.get("/api/agents/movie-recommender/constraint-tags").json()["builtinPresets"] == builtins


def test_presets_persist_across_clients_and_restart(tmp_path):
    path = tmp_path / "movies.db"
    constraints = {
        "tagIds": ["mood.cozy", "exclude.war"], "note": "  Для вечера  ",
        "category": "movie", "yearFrom": 2000, "yearTo": 2020,
        "country": "GB", "originalLanguage": "en", "ageRating": {"country": "GB", "rating": "12"},
        "minTmdbRating": 0, "allowPreviouslyWatched": True,
    }
    with TestClient(create_app(path)) as client:
        assert client.get(PRESETS).json() == []
        created = client.post(PRESETS, json={"name": "  На вечер  ", "constraints": constraints})
        assert created.status_code == 201, created.text
        original = created.json()
        assert original["name"] == "На вечер"
        assert original["schemaVersion"] == 1
        assert original["staleTagIds"] == []
        assert original["constraints"] == {
            **constraints, "tagIds": ["exclude.war", "mood.cozy"], "note": "Для вечера",
        }
        assert client.post(PRESETS, json={"name": "на   ВЕЧЕР", "constraints": {}}).status_code == 409

    original_path = f'{PRESETS}/{original["id"]}'
    with TestClient(create_app(path)) as client:
        assert client.get(PRESETS).json() == [original]
        copied = client.post(PRESETS, json={"name": "Копия", "constraints": original["constraints"]}).json()
        assert copied["id"] != original["id"]
        assert copied["constraints"] == original["constraints"]
        assert client.patch(original_path, json={"name": "копия"}).status_code == 409
        renamed = client.patch(original_path, json={"name": "История"}).json()
        assert renamed == {**original, "name": "История"}
        updated = client.patch(original_path, json={"name": "История", "constraints": {"note": "Классика"}}).json()
        assert updated["id"] == original["id"]
        assert updated["constraints"]["tagIds"] == []
        assert updated["constraints"]["yearFrom"] is None
        assert updated["constraints"]["note"] == "Классика"
        assert client.delete(original_path).status_code == 204
        assert client.delete(original_path).status_code == 404
        assert client.get(PRESETS).json() == [copied]


def test_presets_reject_invalid_snapshots_and_other_owner_ids(tmp_path):
    path = tmp_path / "movies.db"
    with TestClient(create_app(path)) as client:
        database = MovieDatabase(path)
        with closing(database.connect()) as connection, connection:
            connection.execute("INSERT INTO library_owners(id, display_name) VALUES (2, 'Второй владелец')")
        other = RecommendationPresetRepository(database, 2)
        foreign = other.create(RecommendationPresetCreate(name="Вечер", constraints={}))
        assert client.get(f"{PRESETS}?owner_id=2", headers={"X-Owner-Id": "2"}).json() == []
        foreign_url = f"{PRESETS}/{foreign.id}"
        assert client.patch(foreign_url, json={"name": "Новое имя"}).status_code == 404
        assert client.delete(foreign_url).status_code == 404
        assert other.list() == [foreign]
        invalid = [
            {"name": "   ", "constraints": {}},
            {"name": "Длинное " * 20, "constraints": {}},
            {"name": "Вечер", "constraints": {}, "ownerId": 2},
            {"name": "Вечер", "constraints": {}, "wish": "Отдельный шаг"},
            {"name": "Вечер", "constraints": {"botToken": "fake-token"}},
            {"name": "Вечер", "constraints": {"tagIds": ["removed.tag"]}},
            {"name": "Вечер", "constraints": {"yearFrom": 2020, "yearTo": 2000}},
        ]
        for payload in invalid:
            assert client.post(PRESETS, json=payload).status_code == 422
        response = client.post(PRESETS, json={"name": "Вечер", "constraints": {}})
        assert response.status_code == 201
        assert response.json()["id"] != str(foreign.id)
        assert other.list() == [foreign]


def test_failed_write_does_not_replace_preset(tmp_path):
    path = tmp_path / "movies.db"
    with TestClient(create_app(path), raise_server_exceptions=False) as client:
        original = client.post(PRESETS, json={"name": "Вечер", "constraints": {}}).json()
        with closing(MovieDatabase(path).connect()) as connection, connection:
            connection.executescript("""
                CREATE TRIGGER reject_preset_update BEFORE UPDATE ON recommendation_presets
                BEGIN SELECT raise(ABORT, 'test write error'); END;
            """)
        response = client.patch(f'{PRESETS}/{original["id"]}', json={"name": "Новое имя"})
        assert response.status_code == 500
        assert client.get(PRESETS).json() == [original]


def test_stale_tags_reported_without_rewriting_snapshot(tmp_path):
    path = tmp_path / "movies.db"
    with TestClient(create_app(path)) as client:
        created = client.post(PRESETS, json={
            "name": "Старый", "constraints": {"tagIds": ["mood.cozy"]},
        }).json()
        preset_id = created["id"]
        stored = {**created["constraints"], "tagIds": ["mood.cozy", "removed.tag"]}
        database = MovieDatabase(path)
        with closing(database.connect()) as connection, connection:
            connection.execute(
                "UPDATE recommendation_presets SET constraints_json = ? WHERE id = ?",
                (json.dumps(stored), preset_id),
            )
        read = client.get(PRESETS).json()[0]
        assert read["constraints"]["tagIds"] == ["mood.cozy"]
        assert read["staleTagIds"] == ["removed.tag"]
        renamed = client.patch(f"{PRESETS}/{preset_id}", json={"name": "Новое имя"}).json()
        assert renamed["staleTagIds"] == ["removed.tag"]
        with closing(database.connect()) as connection:
            saved = connection.execute("SELECT constraints_json FROM recommendation_presets").fetchone()
        assert json.loads(saved["constraints_json"]) == stored
        replaced = client.patch(f"{PRESETS}/{preset_id}", json={
            "name": "Новое имя", "constraints": read["constraints"],
        }).json()
        assert replaced["staleTagIds"] == []


def test_duplicate_names_are_rejected_during_concurrent_creates(tmp_path):
    database = MovieDatabase(tmp_path / "movies.db")
    database.initialize()
    repository = RecommendationPresetRepository(database, 1)

    def create(name):
        try:
            return repository.create(RecommendationPresetCreate(name=name, constraints={}))
        except DuplicatePresetNameError:
            return None

    with ThreadPoolExecutor(max_workers=2) as executor:
        presets = list(executor.map(create, ["Кино", "КИНО"]))
    assert len([preset for preset in presets if preset is not None]) == 1
    assert len(repository.list()) == 1


def test_migration_upgrades_copy_and_keeps_pre_upgrade_backup(tmp_path, monkeypatch):
    previous_sql = tmp_path / "schema_019"
    previous_sql.mkdir()
    for migration in SQL_DIR.glob("[0-9][0-9][0-9]_*.sql"):
        if int(migration.name.split("_", 1)[0]) <= 19:
            copyfile(migration, previous_sql / migration.name)
    original = MovieDatabase(tmp_path / "original.db")
    with monkeypatch.context() as scoped:
        scoped.setattr(database_module, "SQL_DIR", previous_sql)
        original.initialize()
    with closing(original.connect()) as connection, connection:
        connection.execute("INSERT INTO library_owners(id, display_name) VALUES (2, 'Проверочный владелец')")
    copy = MovieDatabase(tmp_path / "upgrade.db")
    with closing(original.connect()) as source, closing(copy.connect()) as target:
        source.backup(target)
    copy.initialize()
    copy.initialize()
    [backup] = tmp_path.glob("upgrade.db.pre-020-*.bak")
    with closing(copy.connect()) as connection:
        assert MovieDatabase._migration_applied(connection, 20)
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
    for old_path in (original.path, backup):
        with closing(MovieDatabase(old_path).connect()) as connection:
            assert not MovieDatabase._migration_applied(connection, 20)
            assert connection.execute("SELECT display_name FROM library_owners WHERE id = 2").fetchone()[0] == "Проверочный владелец"
    repository = RecommendationPresetRepository(copy, 2)
    assert repository.create(RecommendationPresetCreate(name="После обновления", constraints={})) == repository.list()[0]
