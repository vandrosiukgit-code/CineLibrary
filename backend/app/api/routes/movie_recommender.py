from hashlib import sha256
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Request

from app.agents.movie_librarian import MovieLibrarian
from app.agents.movie_recommender import (
    MovieRecommender,
    MovieRecommenderOutputError,
)
from app.clients.replicate import (
    MINI_MODEL,
    NANO_MODEL,
    ReplicateAPIError,
    ReplicateConfigurationError,
    ReplicateClient,
)
from app.clients.tmdb import TMDBAPIError, TMDBClient, TMDBConfigurationError
from app.repositories.movies import tmdb_source_types
from app.repositories.recommendation_sessions import (
    RecommendationSessionNotFoundError,
)
from app.schemas.recommendations import (
    PromoteRecommendationRequest,
    PromoteRecommendationResponse,
    PromoteRecommendationsRequest,
    PromoteRecommendationsResponse,
    RecommendationProfileAvailability,
    RecommendationPayload,
    StructuredRecommendationRequest,
    RecommendationResponse,
    RecommendationJobRead,
)
from app.services.movie_dna import MovieDNAService
from app.services.recommendation_jobs import RecommendationJobConflictError, RecommendationJobNotFoundError
from app.services.recommendation_promotion import (
    RecommendationPromotionError,
    RecommendationPromotionService,
)
from app.services.taste_profile import TasteProfileBuilder
from app.services.telegram_delivery import (
    TelegramConfigurationError,
    TelegramDeliveryError,
)
from app.services.movie_download import (
    MovieDownloadReviewRequired, MovieDownloadStorageError, PartialMovieDownloadError,
)


router = APIRouter(prefix="/api/agents/movie-recommender", tags=["agents"])


@router.get("/profile-availability", response_model=RecommendationProfileAvailability)
def profile_availability(request: Request):
    movies = request.app.state.movie_repository
    builder = TasteProfileBuilder(movies, movie_dna=MovieDNAService.from_database(movies.database))
    return RecommendationProfileAvailability(**builder.availability())


@router.get("/constraint-options")
def constraint_options(request: Request):
    try:
        return request.app.state.filmography.get_constraint_options()
    except TMDBConfigurationError as error:
        raise HTTPException(503, "Для справочников требуется доступ к TMDB") from error
    except TMDBAPIError as error:
        raise HTTPException(502, "Не удалось загрузить справочники TMDB") from error


def validate_request(
    payload: RecommendationPayload, request: Request,
) -> tuple[dict[int, str], list[dict[str, str | int]], set[str]]:
    if not isinstance(payload, StructuredRecommendationRequest):
        return {}, [], {"movie"}

    constraints = payload.constraints
    possible_types = {constraints.category} if constraints.category in ("movie", "tv") else {"movie", "tv"}

    movies = request.app.state.movie_repository
    reference_works: list[dict[str, str | int]] = []
    for reference in payload.references:
        movie = movies.find_by_tmdb_id(reference.tmdb_id)
        if not movie or not movie["in_library"] or not movie["user_data"]["watched"]:
            raise HTTPException(422, "Ориентир должен быть просмотрен в личной библиотеке")
        if tmdb_source_types(movie) != {reference.media_type}:
            raise HTTPException(422, "Тип ориентира не совпадает с подтверждённым типом TMDB")
        reference_works.append({
            "mediaType": reference.media_type,
            "tmdbId": reference.tmdb_id,
            "title": movie["title"],
            "originalTitle": movie["original_title"],
            "year": movie["release_year"],
        })

    genres = payload.genres
    selected_ids = set(genres.required + genres.preferred + genres.excluded)
    genre_names: dict[int, str] = {}
    filmography = request.app.state.filmography
    if selected_ids:
        movie_genres = {item["id"]: item["name"] for item in filmography.get_genres("movie")}
        tv_genres = {item["id"]: item["name"] for item in filmography.get_genres("tv")}
        genre_names = {genre_id: name for genre_id, name in (tv_genres | movie_genres).items()
                       if genre_id in selected_ids}
        if selected_ids - genre_names.keys():
            raise HTTPException(422, "В запросе есть жанр, отсутствующий в справочнике TMDB")
        available = {"movie": movie_genres, "tv": tv_genres}
        possible_types = {
            media_type for media_type in possible_types
            if set(genres.required).issubset(available[media_type])
        }
        if (constraints.category == "doc" and 99 in genres.excluded
                or constraints.category == "movie" and 99 in genres.required
                or not possible_types):
            raise HTTPException(422, "Обязательные жанры несовместимы с выбранной категорией")

    if constraints.country or constraints.original_language or constraints.age_rating:
        options = filmography.get_constraint_options()
        if constraints.country and constraints.country not in options["countries"]:
            raise HTTPException(422, "Страна производства отсутствует в справочнике TMDB")
        if constraints.original_language and constraints.original_language not in options["languages"]:
            raise HTTPException(422, "Оригинальный язык отсутствует в справочнике TMDB")
        if constraints.age_rating:
            rating = constraints.age_rating
            if rating.rating not in options["certifications"].get(rating.country, []):
                raise HTTPException(422, "Возрастной рейтинг недоступен для указанной страны")
            possible_types = {
                media_type for media_type in possible_types
                if rating.rating in options["certificationsByType"][media_type].get(rating.country, [])
            }
            if not possible_types:
                raise HTTPException(422, "Возрастной рейтинг несовместим с выбранной категорией или жанрами")

    explicit_constraints = constraints.model_dump(exclude={"allow_previously_watched"}, exclude_none=True)
    if not (payload.wish or payload.references or selected_ids or explicit_constraints):
        if payload.use_personal_preferences or payload.use_library_dna_profile:
            availability = profile_availability(request)
            if (payload.use_personal_preferences and availability.personal_preferences
                    or payload.use_library_dna_profile and availability.library_dna_profile):
                return genre_names, reference_works, possible_types
        raise HTTPException(422, "Добавьте пожелание, ориентир, жанр или ограничение")
    return genre_names, reference_works, possible_types


def build_promotion_service(request: Request) -> RecommendationPromotionService:
    return RecommendationPromotionService(
        movies=request.app.state.movie_repository,
        sessions=request.app.state.recommendation_sessions,
        downloads=request.app.state.movie_downloads,
    )


def build_recommender(
    request: Request,
    *,
    cancelled=None,
) -> MovieRecommender:
    brain = ReplicateClient.from_environment(model=MINI_MODEL)
    tmdb = TMDBClient.from_environment()
    movies = request.app.state.movie_repository
    movie_dna = MovieDNAService.from_database(movies.database)
    librarian = MovieLibrarian(
        brain=ReplicateClient.from_environment(model=NANO_MODEL),
        tmdb=tmdb,
        repository=movies,
        mode="recommendation",
        cancelled=cancelled,
    )
    return MovieRecommender(
        brain=brain,
        tmdb=tmdb,
        librarian=librarian,
        profile_builder=TasteProfileBuilder(movies, movie_dna=movie_dna),
        people_repository=request.app.state.people_repository,
        sessions=request.app.state.recommendation_sessions,
        movie_dna=movie_dna,
        movies=movies,
    )


@router.post(
    "/recommend",
    response_model=RecommendationResponse,
    response_model_by_alias=True,
)
def recommend_movies(payload: RecommendationPayload, request: Request):
    try:
        genre_names, reference_works, possible_types = validate_request(payload, request)
        return build_recommender(request).recommend(
            payload, genre_names=genre_names, reference_works=reference_works, allowed_media_types=possible_types,
        )
    except (ReplicateConfigurationError, TMDBConfigurationError) as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except (ReplicateAPIError, TMDBAPIError, MovieRecommenderOutputError) as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@router.post(
    "/recommend/jobs",
    response_model=RecommendationJobRead,
    response_model_by_alias=True,
    status_code=202,
)
def start_recommendation_job(
    payload: RecommendationPayload,
    request: Request,
    request_key: Annotated[str | None, Header(alias="Idempotency-Key", min_length=1, max_length=128)] = None,
):
    jobs = request.app.state.recommendation_jobs
    fingerprint = sha256(payload.model_dump_json().encode()).hexdigest()
    try:
        if request_key is not None:
            existing = jobs.find_by_request_key(request_key, fingerprint)
            if existing is not None:
                return existing
        genre_names, reference_works, possible_types = validate_request(payload, request)
        # Validate credentials before returning a job ID.
        ReplicateClient.from_environment(model=MINI_MODEL)
        TMDBClient.from_environment()
    except (ReplicateConfigurationError, TMDBConfigurationError) as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except TMDBAPIError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    except RecommendationJobConflictError as error:
        raise HTTPException(409, "Ключ запуска уже использован для других параметров") from error

    def run(progress, cancelled):
        return build_recommender(
            request,
            cancelled=cancelled,
        ).recommend(
            payload, progress=progress, cancelled=cancelled,
            genre_names=genre_names, reference_works=reference_works, allowed_media_types=possible_types,
        )

    try:
        return jobs.start(run, fingerprint=fingerprint, request_key=request_key)
    except RecommendationJobConflictError as error:
        raise HTTPException(409, "Ключ запуска уже использован для других параметров") from error


@router.get(
    "/recommend/jobs/{job_id}",
    response_model=RecommendationJobRead,
    response_model_by_alias=True,
)
def get_recommendation_job(job_id: str, request: Request):
    try:
        return request.app.state.recommendation_jobs.get(job_id)
    except RecommendationJobNotFoundError as error:
        raise HTTPException(status_code=404, detail="Recommendation job not found") from error


@router.post(
    "/recommend/jobs/{job_id}/cancel",
    response_model=RecommendationJobRead,
    response_model_by_alias=True,
)
def cancel_recommendation_job(job_id: str, request: Request):
    try:
        return request.app.state.recommendation_jobs.cancel(job_id)
    except RecommendationJobNotFoundError as error:
        raise HTTPException(status_code=404, detail="Recommendation job not found") from error


@router.post(
    "/sessions/{session_id}/promote",
    response_model=PromoteRecommendationResponse,
    response_model_by_alias=True,
)
def promote_recommendation(
    session_id: str,
    payload: PromoteRecommendationRequest,
    request: Request,
):
    try:
        service = build_promotion_service(request)
        return service.promote(session_id, payload.recommendation_id)
    except RecommendationSessionNotFoundError as error:
        raise HTTPException(status_code=404, detail="Recommendation not found") from error
    except (TMDBConfigurationError, TelegramConfigurationError, MovieDownloadStorageError) as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except MovieDownloadReviewRequired as error:
        raise HTTPException(status_code=409, detail=error.detail) from error
    except TelegramDeliveryError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    except TMDBAPIError as error:
        raise HTTPException(status_code=409, detail=error.user_message) from error
    except RecommendationPromotionError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.post(
    "/sessions/{session_id}/promote-many",
    response_model=PromoteRecommendationsResponse,
    response_model_by_alias=True,
)
def promote_recommendations(
    session_id: str,
    payload: PromoteRecommendationsRequest,
    request: Request,
):
    try:
        results = build_promotion_service(request).promote_many(
            session_id, payload.recommendation_ids
        )
        return {"results": results}
    except RecommendationSessionNotFoundError as error:
        raise HTTPException(status_code=404, detail="Recommendation not found") from error
    except (TMDBConfigurationError, TelegramConfigurationError, MovieDownloadStorageError) as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except MovieDownloadReviewRequired as error:
        raise HTTPException(status_code=409, detail=error.detail) from error
    except PartialMovieDownloadError as error:
        raise HTTPException(status_code=502, detail={
            "message": str(error), "deliveredTmdbIds": error.delivered_tmdb_ids,
        }) from error
    except TelegramDeliveryError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    except TMDBAPIError as error:
        raise HTTPException(status_code=409, detail=error.user_message) from error
    except RecommendationPromotionError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
