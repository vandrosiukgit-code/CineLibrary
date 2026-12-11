from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.schemas.movie_research import MovieCardDraft
from app.schemas.movies import AvailabilityStatus, MovieRead
from app.schemas.people import FilmographyMediaType, FilmographyWorkRead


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

    @model_validator(mode="after")
    def validate_years(self) -> RecommendationConstraints:
        if self.year_from is not None and self.year_to is not None and self.year_from > self.year_to:
            raise ValueError("Начальный год должен быть раньше конечного или совпадать с ним")
        return self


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
        keys = {(reference.media_type, reference.tmdb_id) for reference in self.references}
        if len(keys) != len(self.references):
            raise ValueError("Произведение уже добавлено в ориентиры")
        return self


RecommendationPayload = RecommendationRequest | StructuredRecommendationRequest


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
