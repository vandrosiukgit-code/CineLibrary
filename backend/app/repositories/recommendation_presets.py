from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from typing import Literal
from unicodedata import normalize
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from pydantic import ValidationError

from app.database import MovieDatabase
from app.schemas.recommendation_tags import BY_ID
from app.schemas.recommendations import (
    AIPreferencePreset,
    EMOTIONAL_TAG_GROUPS,
    EmotionalPresetSettingsV3,
    RecommendationConstraints,
    RecommendationMoodV3,
    RecommendationPresetCreate,
    RecommendationPresetRead,
    RecommendationPresetUpdate,
    ScopedPresetCreate,
    ScopedPresetRead,
    ScopedPresetUpdate,
    TechnicalPresetSettings,
)


PRESET_SCHEMA_VERSION = 1
PRESET_COLUMNS = """id, name, schema_version, constraints_json, kind, origin, version,
                    created_at, updated_at, legacy_source_id, legacy_issues_json, generation_id, ai_details_json"""


class DuplicatePresetNameError(ValueError):
    pass


def _name_key(name: str) -> str:
    return " ".join(normalize("NFKC", name).split()).casefold()


def _legacy_constraints(raw: str) -> tuple[RecommendationConstraints, list[str], list[str]]:
    source = json.loads(raw)
    if not isinstance(source, dict):
        return RecommendationConstraints(), [], ["constraints"]

    fields = {field.alias or name: field.alias or name for name, field in RecommendationConstraints.model_fields.items()}
    fields.update({name: field.alias or name for name, field in RecommendationConstraints.model_fields.items()})
    known = {}
    stale_fields = set()
    stale_tags = set()
    for key, value in source.items():
        field_name = fields.get(key)
        if field_name is None or (field_name != key and field_name in source):
            stale_fields.add(key)
            continue
        if field_name == "tagIds" and isinstance(value, list):
            stale_tags.update(tag for tag in value if isinstance(tag, str) and tag not in BY_ID)
            selected = list(dict.fromkeys(tag for tag in value if isinstance(tag, str) and tag in BY_ID))
            if {"narrative.brisk", "narrative.measured"} <= set(selected):
                stale_tags.update(("narrative.brisk", "narrative.measured"))
                selected = [tag for tag in selected if tag not in stale_tags]
            if any(not isinstance(tag, str) for tag in value):
                stale_fields.add(key)
            value = selected
        try:
            RecommendationConstraints.model_validate({field_name: value})
        except ValidationError:
            stale_fields.add(key)
        else:
            known[field_name] = value

    year_from, year_to = known.get("yearFrom"), known.get("yearTo")
    if year_from is not None and year_to is not None and year_from > year_to:
        stale_fields.update(("yearFrom", "yearTo"))
        del known["yearFrom"], known["yearTo"]
    return RecommendationConstraints.model_validate(known), sorted(stale_tags), sorted(stale_fields)


def migrate_legacy_presets(connection: sqlite3.Connection) -> None:
    # The archive marker and both derived rows commit together. Deleting a derived row
    # later must not trigger a second import of the same source.
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        sources = connection.execute(
            """SELECT id, owner_id, name, constraints_json FROM recommendation_presets AS preset
               WHERE schema_version = 1 AND NOT EXISTS (
                   SELECT 1 FROM recommendation_preset_legacy_archive WHERE id = preset.id
               ) ORDER BY id""",
        ).fetchall()
        for source in sources:
            source_id, owner_id, name, raw = source
            constraints, stale_tags, stale_fields = _legacy_constraints(raw)
            emotional_tags = [tag for tag in constraints.tag_ids if BY_ID[tag].group in EMOTIONAL_TAG_GROUPS]
            technical = constraints.model_copy(update={"tag_ids": [tag for tag in constraints.tag_ids if tag not in emotional_tags]})
            parts = []
            if emotional_tags:
                parts.append(("emotional", 3, "настроение", RecommendationMoodV3(tag_ids=emotional_tags)))
            if technical.model_dump(exclude_defaults=True) or not parts or stale_tags or stale_fields:
                parts.append(("technical", 2, "предпочтение", TechnicalPresetSettings(
                    constraints=technical, use_personal_preferences=False, use_library_dna_profile=False,
                )))
            connection.execute("INSERT INTO recommendation_preset_legacy_archive VALUES (?, ?, ?, ?)", tuple(source))
            issues = json.dumps({"staleTagIds": stale_tags, "staleFields": stale_fields}, ensure_ascii=False)
            for kind, schema_version, label, settings in parts:
                suffix = f" — {label}"
                serial = 1
                while True:
                    ending = suffix if serial == 1 else f"{suffix} ({serial})"
                    derived_name = name[:80 - len(ending)].rstrip() + ending
                    if not connection.execute(
                        "SELECT 1 FROM recommendation_presets WHERE owner_id = ? AND name_key = ?",
                        (owner_id, _name_key(derived_name)),
                    ).fetchone():
                        break
                    serial += 1
                derived_id = str(uuid5(NAMESPACE_URL, f"CineLibrary/presets/{source_id}/{kind}"))
                connection.execute(
                    """INSERT INTO recommendation_presets
                       (id, owner_id, name, name_key, schema_version, constraints_json, kind,
                        legacy_source_id, legacy_issues_json, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,
                               strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))""",
                    (derived_id, owner_id, derived_name, _name_key(derived_name), schema_version,
                     settings.model_dump_json(by_alias=True), kind, source_id, issues),
                )


def _read_preset(row: sqlite3.Row) -> RecommendationPresetRead | ScopedPresetRead:
    version = row["schema_version"]
    if version in (2, 3):
        settings = json.loads(row["constraints_json"])
        tags_owner = settings if row["kind"] == "emotional" else settings.setdefault("constraints", {})
        tags = tags_owner.get("tagIds", [])
        tags_owner["tagIds"] = [tag for tag in tags if tag in BY_ID]
        issues = json.loads(row["legacy_issues_json"])
        return ScopedPresetRead.model_validate({
            "id": row["id"], "name": row["name"],
            "schemaVersion": version,
            "preset": {"kind": row["kind"], "settings": settings, **({"scaleVersion": 3} if version == 3 else {})},
            "origin": row["origin"], "version": row["version"],
            "createdAt": row["created_at"], "updatedAt": row["updated_at"],
            "legacySourceId": row["legacy_source_id"], "staleFields": issues.get("staleFields", []),
            "generationId": row["generation_id"], "aiDetails": json.loads(row["ai_details_json"]) or None,
            "staleTagIds": list(dict.fromkeys(issues.get("staleTagIds", []) + [tag for tag in tags if tag not in BY_ID])),
        })
    if row["schema_version"] != PRESET_SCHEMA_VERSION:
        raise ValueError("Неподдерживаемая версия схемы пресета")
    constraints, stale_tags, stale_fields = _legacy_constraints(row["constraints_json"])
    return RecommendationPresetRead(
        id=row["id"], name=row["name"], schema_version=row["schema_version"],
        constraints=constraints, stale_tag_ids=stale_tags, stale_fields=stale_fields,
    )


class RecommendationPresetRepository:
    def __init__(self, database: MovieDatabase, owner_id: int) -> None:
        self.database = database
        self.owner_id = owner_id

    def list(
        self, *, scoped: bool = False, kind: Literal["emotional", "technical"] | None = None,
        include_ai: bool = True,
    ) -> list[RecommendationPresetRead | ScopedPresetRead]:
        with closing(self.database.connect()) as connection:
            rows = connection.execute(
                f"""
                SELECT {PRESET_COLUMNS}
                FROM recommendation_presets AS preset
                WHERE owner_id = ? AND (origin <> 'ai' OR (? AND ai_active = 1))
                    AND (? IS NULL OR kind IN ('legacy', ?)) AND (
                    (? AND (schema_version > 1 OR NOT EXISTS (
                        SELECT 1 FROM recommendation_preset_legacy_archive WHERE id = preset.id
                    ))) OR (NOT ? AND schema_version = 1)
                )
                ORDER BY name_key, id
                """,
                (self.owner_id, include_ai, kind, kind, scoped, scoped),
            ).fetchall()
        return [_read_preset(row) for row in rows]

    def list_ai(self) -> list[ScopedPresetRead]:
        with closing(self.database.connect()) as connection:
            rows = connection.execute(
                f"""SELECT {PRESET_COLUMNS} FROM recommendation_presets
                    WHERE owner_id = ? AND origin = 'ai' AND ai_active = 1 ORDER BY name, id""",
                (self.owner_id,),
            ).fetchall()
        return [_read_preset(row) for row in rows]

    def publish_ai_collection(
        self, connection: sqlite3.Connection, generation_id: str,
        presets: list[tuple[str, AIPreferencePreset]], *, model_version: str, prompt_version: str,
    ) -> None:
        if not presets:
            raise ValueError("An empty AI collection cannot be published")
        connection.execute(
            "UPDATE recommendation_presets SET ai_active = 0 WHERE owner_id = ? AND origin = 'ai' AND ai_active = 1",
            (self.owner_id,),
        )
        archived = []
        for profile_key, preset in presets:
            preset_id = str(uuid5(NAMESPACE_URL, f"CineLibrary/presets/ai/{self.owner_id}/{profile_key}"))
            settings = preset.settings.model_dump_json(by_alias=True)
            details = preset.model_dump_json(by_alias=True, exclude={"name", "settings", "schema_version"})
            previous = connection.execute(
                """SELECT name, constraints_json, ai_details_json FROM recommendation_presets
                   WHERE id = ? AND owner_id = ? AND origin = 'ai'""", (preset_id, self.owner_id),
            ).fetchone()
            if previous is None:
                row = connection.execute(
                    f"""INSERT INTO recommendation_presets
                        (id, owner_id, name, name_key, schema_version, constraints_json, kind, origin,
                         generation_id, ai_details_json, created_at, updated_at)
                        VALUES (?, ?, ?, ?, 2, ?, 'technical', 'ai', ?, ?,
                                strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                        RETURNING {PRESET_COLUMNS}""",
                    (preset_id, self.owner_id, preset.name, f"\0ai:{preset_id}", settings, generation_id, details),
                ).fetchone()
            else:
                changed = (previous["name"], previous["constraints_json"], previous["ai_details_json"]) != (
                    preset.name, settings, details,
                )
                row = connection.execute(
                    f"""UPDATE recommendation_presets SET name = ?, constraints_json = ?, ai_details_json = ?,
                               generation_id = ?, ai_active = 1, version = version + ?,
                               updated_at = CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ELSE updated_at END
                        WHERE id = ? AND owner_id = ? AND origin = 'ai' RETURNING {PRESET_COLUMNS}""",
                    (preset.name, settings, details, generation_id, changed, changed, preset_id, self.owner_id),
                ).fetchone()
            archived.append(_read_preset(row).model_dump(mode="json", by_alias=True))
        connection.execute(
            """INSERT INTO preset_builder_collection_history
               (generation_id, owner_id, model_version, prompt_version, presets_json) VALUES (?, ?, ?, ?, ?)""",
            (generation_id, self.owner_id, model_version, prompt_version, json.dumps(archived, ensure_ascii=False)),
        )

    def create(self, preset: RecommendationPresetCreate | ScopedPresetCreate) -> RecommendationPresetRead | ScopedPresetRead:
        if isinstance(preset, ScopedPresetCreate):
            version = 3 if isinstance(preset.preset, EmotionalPresetSettingsV3) else 2
            kind, settings = preset.preset.kind, preset.preset.settings
        else:
            version, kind, settings = PRESET_SCHEMA_VERSION, "legacy", preset.constraints
        with closing(self.database.connect()) as connection, connection:
            row = connection.execute(
                f"""
                INSERT INTO recommendation_presets
                    (id, owner_id, name, name_key, schema_version, constraints_json, kind, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?,
                        strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                ON CONFLICT (owner_id, name_key) DO NOTHING
                RETURNING {PRESET_COLUMNS}
                """,
                (
                    str(uuid4()), self.owner_id, preset.name, _name_key(preset.name),
                    version, settings.model_dump_json(by_alias=True), kind,
                ),
            ).fetchone()
            if row is None:
                raise DuplicatePresetNameError
            return _read_preset(row)

    def update(
        self, preset_id: UUID, preset: RecommendationPresetUpdate | ScopedPresetUpdate,
    ) -> RecommendationPresetRead | ScopedPresetRead | None:
        if isinstance(preset, ScopedPresetUpdate):
            version = 3 if isinstance(preset.preset, EmotionalPresetSettingsV3) else 2
            kind = preset.preset.kind if preset.preset is not None else None
            settings = preset.preset.settings if preset.preset is not None else None
        else:
            version, kind, settings = PRESET_SCHEMA_VERSION, "legacy", preset.constraints
        constraints = settings.model_dump_json(by_alias=True) if settings is not None else None
        try:
            with closing(self.database.connect()) as connection, connection:
                row = connection.execute(
                    f"""
                    UPDATE recommendation_presets
                    SET name = ?, name_key = ?, constraints_json = COALESCE(?, constraints_json),
                        schema_version = CASE WHEN ? = 3 THEN 3 ELSE schema_version END,
                        version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                    WHERE owner_id = ? AND id = ? AND origin = 'user'
                        AND (schema_version = ? OR (? = 3 AND schema_version = 2)
                             OR (? IS NULL AND ? = 2 AND schema_version = 3))
                        AND (kind = ? OR ? IS NULL)
                    RETURNING {PRESET_COLUMNS}
                    """,
                    (preset.name, _name_key(preset.name), constraints, version, self.owner_id, str(preset_id),
                     version, version, kind, version, kind, kind),
                ).fetchone()
                return _read_preset(row) if row is not None else None
        except sqlite3.IntegrityError as error:
            if error.sqlite_errorcode == sqlite3.SQLITE_CONSTRAINT_UNIQUE:
                raise DuplicatePresetNameError from error
            raise

    def delete(self, preset_id: UUID, *, scoped: bool = False) -> bool:
        with closing(self.database.connect()) as connection, connection:
            cursor = connection.execute(
                """DELETE FROM recommendation_presets WHERE owner_id = ? AND id = ? AND origin = 'user'
                   AND ((? AND schema_version IN (2, 3)) OR (NOT ? AND schema_version = 1))""",
                (self.owner_id, str(preset_id), scoped, scoped),
            )
            return cursor.rowcount > 0
