from __future__ import annotations

import re
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from app.schemas.movie_research import MovieCardDraft
from app.schemas.movies import AvailabilityStatus, MovieRead
from app.schemas.people import FilmographyMediaType, FilmographyWorkRead
from app.schemas.recommendation_tags import BY_ID


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class ConfiguratorAnswer(StrictModel):
    card_id: str = Field(alias="cardId", min_length=1, max_length=80)
    title: str = Field(min_length=1, max_length=200)
    values: list[str] = Field(max_length=50)
    skipped: bool = False


class ReferenceMovie(StrictModel):
    tmdb_id: int = Field(alias="tmdbId", gt=0)
    relation: Literal["similar", "avoid"]
    media_type: Literal["movie", "tv"] | None = Field(default=None, alias="mediaType")
    note: str | None = Field(default=None, max_length=500)


class RecommendationRequest(StrictModel):
    count: int = Field(default=5, ge=1, le=10)
    answers: list[ConfiguratorAnswer] = Field(min_length=1, max_length=10)
    references: list[ReferenceMovie] = Field(default_factory=list)
    use_personal_preferences: bool = Field(default=True, alias="usePersonalPreferences", strict=True)
    use_library_dna_profile: bool = Field(default=True, alias="useLibraryDnaProfile", strict=True)


TMDBGenreId = Annotated[int, Field(gt=0, strict=True)]
CountryCode = Annotated[str, StringConstraints(pattern=r"^[A-Z]{2}$")]
LanguageCode = Annotated[str, StringConstraints(pattern=r"^[a-z]{2}$")]


class RecommendationGenres(StrictModel):
    required: list[TMDBGenreId] = Field(default_factory=list, max_length=50)
    preferred: list[TMDBGenreId] = Field(default_factory=list, max_length=50)
    excluded: list[TMDBGenreId] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def validate_unique_ids(self) -> RecommendationGenres:
        ids = self.required + self.preferred + self.excluded
        if len(ids) != len(set(ids)):
            raise ValueError("Для жанра можно задать только одно состояние")
        return self


class RecommendationAgeRating(StrictModel):
    country: CountryCode
    rating: str = Field(min_length=1, max_length=16)


class RecommendationConstraints(StrictModel):
    tag_ids: list[Annotated[str, StringConstraints(max_length=80)]] = Field(
        default_factory=list, alias="tagIds", max_length=100,
    )
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] = ""
    category: Literal["movie", "tv", "doc"] | None = None
    year_from: int | None = Field(default=None, alias="yearFrom", ge=1888, le=2200, strict=True)
    year_to: int | None = Field(default=None, alias="yearTo", ge=1888, le=2200, strict=True)
    country: CountryCode | None = None
    original_language: LanguageCode | None = Field(default=None, alias="originalLanguage")
    age_rating: RecommendationAgeRating | None = Field(default=None, alias="ageRating")
    min_tmdb_rating: float | None = Field(
        default=None, alias="minTmdbRating", ge=0, le=10, strict=True, allow_inf_nan=False,
    )
    allow_previously_watched: bool = Field(default=False, alias="allowPreviouslyWatched", strict=True)

    @field_validator("tag_ids")
    @classmethod
    def validate_tags(cls, values: list[str]) -> list[str]:
        if len(values) != len(set(values)):
            raise ValueError("Каждый тег можно выбрать только один раз")
        for value in values:
            if value not in BY_ID:
                raise ValueError(f"Неизвестный тег ограничений: {value}")
        if "narrative.brisk" in values and "narrative.measured" in values:
            raise ValueError("Выберите основной темп повествования: размеренный или динамичный")
        return sorted(values)

    @model_validator(mode="after")
    def validate_years(self) -> RecommendationConstraints:
        if self.year_from is not None and self.year_to is not None and self.year_from > self.year_to:
            raise ValueError("Начальный год должен быть раньше конечного или совпадать с ним")
        return self


RecommendationPresetName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class RecommendationPresetCreate(StrictModel):
    name: RecommendationPresetName
    constraints: RecommendationConstraints


class RecommendationPresetUpdate(StrictModel):
    name: RecommendationPresetName
    constraints: RecommendationConstraints | None = None


class RecommendationPresetRead(StrictModel):
    id: UUID
    name: RecommendationPresetName
    schema_version: int = Field(alias="schemaVersion")
    constraints: RecommendationConstraints
    stale_tag_ids: list[str] = Field(default_factory=list, alias="staleTagIds")
    stale_fields: list[str] = Field(default_factory=list, alias="staleFields")


class TypedReferenceMovie(ReferenceMovie):
    tmdb_id: int = Field(alias="tmdbId", gt=0, strict=True)
    media_type: Literal["movie", "tv"] = Field(alias="mediaType")


class StructuredRecommendationRequest(StrictModel):
    wish: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)] = ""
    use_personal_preferences: bool = Field(default=True, alias="usePersonalPreferences", strict=True)
    use_library_dna_profile: bool = Field(default=True, alias="useLibraryDnaProfile", strict=True)
    references: list[TypedReferenceMovie] = Field(default_factory=list, max_length=50)
    genres: RecommendationGenres = Field(default_factory=RecommendationGenres)
    constraints: RecommendationConstraints = Field(default_factory=RecommendationConstraints)
    limit: int = Field(default=5, ge=1, le=10, strict=True)

    @model_validator(mode="after")
    def validate_references(self) -> StructuredRecommendationRequest:
        if "exclude.war" in self.constraints.tag_ids and 10752 in self.genres.required:
            raise ValueError("Исключение «Война» несовместимо с обязательным военным жанром")
        keys = {(reference.media_type, reference.tmdb_id) for reference in self.references}
        if len(keys) != len(self.references):
            raise ValueError("Произведение уже добавлено в ориентиры")
        return self


EmotionalScale = Annotated[int, Field(ge=1, le=5, strict=True)]
SessionMoodScale = Annotated[int, Field(ge=0, le=10, strict=True)]
EmotionalText = Annotated[str, StringConstraints(max_length=1000)]
Experience = Literal[
    "relax", "cheer_up", "comfort", "escape", "immerse", "adventure",
    "surprise", "tension", "think", "inspire", "move", "aesthetic",
]


class RecommendationMood(StrictModel):
    wish: Annotated[str, StringConstraints(max_length=4000)] = ""
    tag_ids: list[str] = Field(default_factory=list, alias="tagIds", max_length=100)
    experiences: list[Experience] = Field(default_factory=list, max_length=12)
    emotional_load: EmotionalScale | None = Field(default=None, alias="emotionalLoad")
    intellectual_load: EmotionalScale | None = Field(default=None, alias="intellectualLoad")
    aftertaste: EmotionalText = ""
    avoid: EmotionalText = ""

    @model_validator(mode="after")
    def validate_selections(self) -> RecommendationMood:
        if any(tag not in BY_ID or BY_ID[tag].group not in EMOTIONAL_TAG_GROUPS for tag in self.tag_ids):
            raise ValueError("В блоке настроения допустимы только эмоциональные теги")
        if len(self.tag_ids) != len(set(self.tag_ids)) or len(self.experiences) != len(set(self.experiences)):
            raise ValueError("Каждый тег или впечатление можно выбрать только один раз")
        return self


RecommendationCategory = Literal["movie", "tv", "doc"]
RecommendationSubgenres = Annotated[list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]], Field(max_length=12)]


class RecommendationPreferences(StrictModel):
    search_scope: Literal["all", "library"] = Field(default="all", alias="searchScope")
    availability: Literal["on_disk", "off_disk"] | None = None
    use_personal_preferences: bool = Field(default=True, alias="usePersonalPreferences", strict=True)
    use_library_dna_profile: bool = Field(default=True, alias="useLibraryDnaProfile", strict=True)
    references: list[TypedReferenceMovie] = Field(default_factory=list, max_length=50)
    genres: RecommendationGenres = Field(default_factory=RecommendationGenres)
    constraints: RecommendationConstraints = Field(default_factory=RecommendationConstraints)
    categories: list[RecommendationCategory] | None = Field(default=None, max_length=3)
    subgenres: RecommendationSubgenres | None = None
    acknowledged_unverified_tags: list[str] = Field(
        default_factory=list, alias="acknowledgedUnverifiedTags", max_length=100,
    )


MoodChoice = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
MoodChoices = Annotated[list[MoodChoice], Field(max_length=10)]


class MoodSelections(StrictModel):
    impressions: MoodChoices = Field(default_factory=list)
    atmosphere: MoodChoices = Field(default_factory=list)
    humor: MoodChoices = Field(default_factory=list)
    aftertaste: MoodChoices = Field(default_factory=list)
    unwanted: MoodChoices = Field(default_factory=list)


class RecommendationMoodV3(RecommendationMood):
    emotional_load: SessionMoodScale | None = Field(default=None, alias="emotionalLoad")
    intellectual_load: SessionMoodScale | None = Field(default=None, alias="intellectualLoad")
    humor_amount: SessionMoodScale | None = Field(default=None, alias="humorAmount")
    optimism: SessionMoodScale | None = None
    selections: MoodSelections = Field(default_factory=MoodSelections)


class RecommendationPreferencesV3(RecommendationPreferences):
    use_personal_preferences: bool = Field(default=False, alias="usePersonalPreferences", strict=True)
    use_library_dna_profile: bool = Field(default=False, alias="useLibraryDnaProfile", strict=True)


EMOTIONAL_TAG_GROUPS = {"mood", "emotion", "humor", "ending"}


class TechnicalPresetSettings(RecommendationPreferences):
    @model_validator(mode="after")
    def validate_preset(self) -> TechnicalPresetSettings:
        if self.acknowledged_unverified_tags:
            raise ValueError("Согласие на запуск без запретов нельзя сохранить в пресете")
        if any(BY_ID[tag].group in EMOTIONAL_TAG_GROUPS for tag in self.constraints.tag_ids):
            raise ValueError("Эмоциональные теги нужно указать в блоке настроения")
        if "exclude.war" in self.constraints.tag_ids and 10752 in self.genres.required:
            raise ValueError("Исключение «Война» несовместимо с обязательным военным жанром")
        if len({(reference.media_type, reference.tmdb_id) for reference in self.references}) != len(self.references):
            raise ValueError("Произведение уже добавлено в ориентиры")
        return self


class EmotionalPresetSettings(StrictModel):
    kind: Literal["emotional"]
    settings: RecommendationMood


class EmotionalPresetSettingsV3(StrictModel):
    kind: Literal["emotional"]
    scale_version: Literal[3] = Field(alias="scaleVersion")
    settings: RecommendationMoodV3


class TechnicalPreset(StrictModel):
    kind: Literal["technical"]
    settings: TechnicalPresetSettings


ScopedPresetSettings = EmotionalPresetSettings | EmotionalPresetSettingsV3 | TechnicalPreset


class ScopedPresetCreate(StrictModel):
    name: RecommendationPresetName
    preset: ScopedPresetSettings


class ScopedPresetUpdate(StrictModel):
    name: RecommendationPresetName
    preset: ScopedPresetSettings | None = None


class PresetEvidenceMovie(StrictModel):
    media_type: Literal["movie", "tv"] = Field(alias="mediaType")
    tmdb_id: int = Field(alias="tmdbId", gt=0, strict=True)


class AIPresetDetails(StrictModel):
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]
    rationale: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=320)]
    evidence: list[PresetEvidenceMovie] = Field(min_length=1, max_length=12)


class AIPreferencePreset(AIPresetDetails):
    name: RecommendationPresetName
    schema_version: Literal[2] = Field(alias="schemaVersion")
    settings: TechnicalPresetSettings


class ScopedPresetRead(ScopedPresetCreate):
    id: UUID
    schema_version: Literal[2, 3] = Field(default=2, alias="schemaVersion")
    origin: Literal["user", "ai"]
    version: int = Field(ge=1)
    created_at: str = Field(alias="createdAt")
    updated_at: str = Field(alias="updatedAt")
    legacy_source_id: UUID | None = Field(default=None, alias="legacySourceId")
    generation_id: str | None = Field(default=None, alias="generationId")
    ai_details: AIPresetDetails | None = Field(default=None, alias="aiDetails")
    stale_tag_ids: list[str] = Field(default_factory=list, alias="staleTagIds")
    stale_fields: list[str] = Field(default_factory=list, alias="staleFields")


class NormalizedConfiguratorRequest(StructuredRecommendationRequest):
    mood_signals: dict[str, Any] = Field(alias="moodSignals")
    search_scope: Literal["all", "library"] = Field(alias="searchScope")
    availability: Literal["on_disk", "off_disk"] | None
    categories: list[RecommendationCategory] | None = None
    subgenres: RecommendationSubgenres | None = None
    original_request: dict[str, Any] = Field(exclude=True)


class TextExclusion(StrictModel):
    source: Literal["wish", "note"]
    text: Annotated[str, StringConstraints(min_length=1, max_length=4000)]


class UnverifiedTextExclusions(ValueError):
    def __init__(self, exclusions: list[TextExclusion]) -> None:
        super().__init__("Подтвердите подбор без непроверяемых запретов из текста")
        self.exclusions = exclusions


_EXPLICIT_EXCLUSION = re.compile(
    r"(?P<clause>[^,;.!?\n]*?)(?P<marker>\b(?:ни\s+в\s+коем\s+случае|исключить|исключите|исключи|"
    r"не\s+предлагать|не\s+предлагайте|не\s+предлагай|без)\b)\s+"
    r"(?P<target>[^,;.!?\n]+?)(?=\s+и\s+(?:хочу|хочется|чтобы|желательно)\b|[,;.!?\n]|$)",
    re.IGNORECASE,
)
_SOFT_PREFIX = re.compile(
    r"(?:не\s+хотелось\s+бы|не\s+очень\s+хочется|желательно|по\s+возможности|"
    r"предпочтительно|лучше|было\s+бы\s+хорошо)\b",
    re.IGNORECASE,
)
_GENRE_EXCLUSION = {
    "комедии": 35, "комедий": 35, "комедийного жанра": 35,
}


def _extract_text_exclusions(
    text: str, source: Literal["wish", "note"],
) -> tuple[str, list[TextExclusion], set[int], bool]:
    exclusions: list[TextExclusion] = []
    genres: set[int] = set()
    war_conflict = False
    ranges = []
    for match in _EXPLICIT_EXCLUSION.finditer(text):
        prefix = match["clause"]
        quoted = prefix.rfind("«") > prefix.rfind("»") or prefix.count('"') % 2 == 1
        if quoted or _SOFT_PREFIX.search(prefix) or re.search(r"\bне\s+$", prefix, re.IGNORECASE):
            continue
        start = match.start("marker")
        target = match["target"].strip().casefold()
        genre = _GENRE_EXCLUSION.get(target)
        if genre is not None:
            genres.add(genre)
        else:
            war_conflict |= bool(re.match(r"воен(?:ных?|ного|ные|ной)\b|войн[уы]\b", target))
            exclusions.append(TextExclusion(source=source, text=text[start:match.end()].strip()))
        ranges.append((start, match.end()))
    for start, end in reversed(ranges):
        text = text[:start] + " " + text[end:]
    if ranges:
        text = text.strip(" ,;.!?\n\t")
    return text, exclusions, genres, war_conflict


class ConfiguratorRecommendationRequest(StrictModel):
    schema_version: Literal[2] = Field(alias="schemaVersion")
    emotional: RecommendationMood = Field(default_factory=RecommendationMood)
    technical: RecommendationPreferences = Field(default_factory=RecommendationPreferences)
    limit: int = Field(default=5, ge=1, le=10, strict=True)
    acknowledged_text_exclusions: list[TextExclusion] = Field(
        default_factory=list, alias="acknowledgedTextExclusions", max_length=100,
    )

    def normalize(self) -> NormalizedConfiguratorRequest:
        mood = self.emotional
        technical = self.technical
        if any(BY_ID[tag].group in EMOTIONAL_TAG_GROUPS for tag in technical.constraints.tag_ids):
            raise ValueError("Эмоциональные теги нужно указать в блоке настроения")
        unverified = {tag for tag in technical.constraints.tag_ids if BY_ID[tag].mode == "exclude"}
        wish, wish_exclusions, wish_genres, wish_war = _extract_text_exclusions(mood.wish, "wish")
        note, note_exclusions, note_genres, note_war = _extract_text_exclusions(technical.constraints.note, "note")
        text_genres = wish_genres | note_genres
        if text_genres.intersection(technical.genres.required):
            raise ValueError("Запрет жанра в тексте противоречит обязательному жанру на вкладке «Предпочтение»")
        if (wish_war or note_war or "exclude.war" in unverified) and 10752 in technical.genres.required:
            raise ValueError("Исключение «Война» несовместимо с обязательным военным жанром")
        acknowledged = technical.acknowledged_unverified_tags
        if sorted(acknowledged) != sorted(unverified):
            raise ValueError("Подтвердите подбор без непроверяемых смысловых запретов")
        text_exclusions = wish_exclusions + note_exclusions
        if len(text_exclusions) > 100:
            raise ValueError("Сократите список запретов в пожелании и уточнении")
        if self.acknowledged_text_exclusions != text_exclusions:
            raise UnverifiedTextExclusions(text_exclusions)
        constraints = technical.constraints.model_dump()
        constraints["note"] = note
        constraints["tag_ids"] = mood.tag_ids + [
            tag for tag in technical.constraints.tag_ids if tag not in unverified
        ]
        mood_signals = mood.model_dump(
            by_alias=True, exclude={"wish", "tag_ids", "aftertaste", "avoid"}, exclude_defaults=True,
        ) | {
            key: value.strip() for key, value in (("aftertaste", mood.aftertaste), ("avoid", mood.avoid))
            if value.strip()
        }
        if self.schema_version == 3:
            constraints["allow_previously_watched"] = False
            if technical.categories is not None:
                constraints["category"] = None
            if mood_signals.keys() & {"emotionalLoad", "intellectualLoad", "humorAmount", "optimism"}:
                mood_signals["scaleRange"] = [0, 10]
        return NormalizedConfiguratorRequest(
            wish=wish,
            use_personal_preferences=technical.use_personal_preferences,
            use_library_dna_profile=technical.use_library_dna_profile,
            references=technical.references,
            genres=RecommendationGenres(
                required=technical.genres.required,
                preferred=[genre for genre in technical.genres.preferred if genre not in text_genres],
                excluded=sorted(set(technical.genres.excluded) | text_genres),
            ),
            constraints=constraints,
            limit=self.limit,
            search_scope=technical.search_scope,
            availability=technical.availability,
            categories=technical.categories or None,
            subgenres=technical.subgenres or None,
            mood_signals=mood_signals,
            original_request=self.model_dump(by_alias=True),
        )


class ConfiguratorRecommendationRequestV3(ConfiguratorRecommendationRequest):
    schema_version: Literal[3] = Field(alias="schemaVersion")
    emotional: RecommendationMoodV3 = Field(default_factory=RecommendationMoodV3)
    technical: RecommendationPreferencesV3 = Field(default_factory=RecommendationPreferencesV3)


RecommendationPayload = (
    RecommendationRequest | StructuredRecommendationRequest
    | ConfiguratorRecommendationRequest | ConfiguratorRecommendationRequestV3
)


class RecommendationProfileAvailability(StrictModel):
    personal_preferences: bool = Field(alias="personalPreferences")
    library_dna_profile: bool = Field(alias="libraryDnaProfile")


class SuggestedMovie(StrictModel):
    title: str = Field(min_length=1, max_length=300)
    original_title: str | None = Field(default=None, alias="originalTitle")
    release_year: int | None = Field(default=None, alias="releaseYear", ge=1888, le=2200)
    relevance: int = Field(ge=0, le=100)
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]


class RecommendationMatch(StrictModel):
    label: str = Field(min_length=1, max_length=300)
    score: int | None = Field(default=None, ge=0, le=100)
    detail: str = Field(default="", max_length=240)


class GeminiSuggestedMovie(SuggestedMovie):
    violated_exclusions: list[str] = Field(default_factory=list, alias="violatedExclusions", max_length=100)
    wish_matches: dict[str, list[RecommendationMatch]] = Field(default_factory=dict, alias="wishMatches")
    media_type: FilmographyMediaType = Field(default="movie", alias="mediaType")


class RecommendationBreakdown(StrictModel):
    chef_pick: bool = Field(alias="chefPick")
    wish_score: int | None = Field(alias="wishScore", ge=0, le=100)
    reference_score: int | None = Field(alias="referenceScore", ge=0, le=100)
    matches: list[RecommendationMatch]
    summary: str
    preferred_genre_bonus: int = Field(default=0, alias="preferredGenreBonus", ge=0, le=10)


class TemporaryPerson(StrictModel):
    tmdb_id: int = Field(alias="tmdbId", gt=0)
    name: str
    display_name: str = Field(alias="displayName")
    profile_url: str | None = Field(alias="profileUrl")
    in_people_database: bool = Field(alias="inPeopleDatabase")


class TemporaryRecommendation(StrictModel):
    id: str
    tmdb_id: int | None = Field(default=None, alias="tmdbId")
    suggestion: SuggestedMovie
    status: Literal["draft_ready", "already_exists", "ambiguous", "not_found", "failed"]
    movie: MovieCardDraft | None
    existing_movie_id: int | None = Field(alias="existingMovieId")
    people: list[TemporaryPerson]
    issues: list[str]
    score_explanation: str | None = Field(default=None, alias="scoreExplanation")
    breakdown: RecommendationBreakdown | None = None
    can_request_download: bool = Field(default=True, alias="canRequestDownload")
    availability: AvailabilityStatus | None = None
    media_type: FilmographyMediaType = Field(default="movie", alias="mediaType")
    work: FilmographyWorkRead | None = None


class RecommendationResponse(StrictModel):
    session_id: str = Field(alias="sessionId")
    taste_profile: dict[str, Any] = Field(alias="tasteProfile")
    prompt: str
    movies: list[TemporaryRecommendation]
    shortfall_reasons: list[str] = Field(default_factory=list, alias="shortfallReasons")


class RecommendationJobLog(StrictModel):
    sequence: int = Field(ge=1)
    created_at: str = Field(alias="createdAt")
    message: str


class RecommendationJobRead(StrictModel):
    job_id: str = Field(alias="jobId")
    status: Literal["pending", "running", "completed", "failed", "cancelled"]
    logs: list[RecommendationJobLog]
    result: RecommendationResponse | None = None
    error: str | None = None


class PromoteRecommendationRequest(StrictModel):
    recommendation_id: str = Field(alias="recommendationId", min_length=1)


class PromoteRecommendationsRequest(StrictModel):
    recommendation_ids: list[str] = Field(
        alias="recommendationIds", min_length=1, max_length=5
    )


class PromoteRecommendationResponse(StrictModel):
    movie: MovieRead
    download_request_id: int = Field(alias="downloadRequestId")


class PromoteRecommendationsResponse(StrictModel):
    results: list[PromoteRecommendationResponse]


class GeminiRecommendationOutput(StrictModel):
    movies: list[GeminiSuggestedMovie]
    feature_labels: dict[int, str] = Field(default_factory=dict, alias="featureLabels")
