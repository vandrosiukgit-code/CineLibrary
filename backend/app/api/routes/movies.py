import logging
import sqlite3
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, Path, Query, Request

from app.clients.tmdb import TMDBAPIError, TMDBClient, TMDBConfigurationError
from app.repositories.movies import (
    DownloadAttemptConflict,
    MovieAlreadyExistsError,
    MovieRepository,
    UnknownTasteTagError,
    tmdb_source_types,
)
from app.services.people_sync import PeopleSynchronizer
from app.schemas.movies import (
    AvailabilityStatus,
    DownloadRequestCreate,
    DownloadRequestRead,
    DownloadReviewRequest,
    MovieDraftImportRequest,
    MovieRead,
    MovieDownloadResult,
    TMDBDownloadRequestCreate,
    TasteTagRead,
    TelegramSettingsRead,
    TelegramSettingsUpdate,
    TelegramChatDiscoveryRequest,
    TelegramChatRead,
    TelegramRecipientRead,
    TelegramRecipientRequest,
    TelegramTestRead,
    UserDataUpdate,
)
from app.services.telegram_delivery import (
    MAX_ALBUM_FILMS,
    TelegramConfigurationError,
    TelegramDeliveryError,
)
from app.services.movie_download import (
    MovieDownloadReviewRequired, MovieDownloadStorageError, PartialMovieDownloadError,
)


router = APIRouter(prefix="/api/movies", tags=["movies"])
logger = logging.getLogger(__name__)


def sync_movie_people(
    synchronizer: PeopleSynchronizer, movie_id: int, tmdb_id: int
) -> None:
    try:
        synchronizer.sync_movie(movie_id, tmdb_id)
    except Exception:
        logger.exception("Automatic people sync failed for movie %s", movie_id)


def get_repository(request: Request) -> MovieRepository:
    return request.app.state.movie_repository


@router.get("", response_model=list[MovieRead], response_model_by_alias=True)
def list_movies(
    request: Request,
    search: Annotated[str | None, Query(max_length=200)] = None,
    watched: bool | None = None,
    personal_library: bool = Query(False, alias="personalLibrary"),
    include_media: bool = Query(False, alias="includeMedia"),
    in_wishlist: bool | None = Query(default=None, alias="inWishlist"),
    availability: AvailabilityStatus | None = None,
    genre: str | None = None,
    personal_rating_min: Annotated[
        int | None, Query(alias="personalRatingMin", ge=1, le=5)
    ] = None,
    personal_rating_max: Annotated[
        int | None, Query(alias="personalRatingMax", ge=1, le=5)
    ] = None,
    has_personal_rating: bool | None = Query(
        default=None, alias="hasPersonalRating"
    ),
    has_taste_tags: bool | None = Query(default=None, alias="hasTasteTags"),
    tag_code: str | None = Query(default=None, alias="tagCode", max_length=100),
    sort: Literal[
        "release_desc", "release_asc", "title_asc", "rating_desc"
    ] = "release_desc",
):
    return get_repository(request).list_movies(
        search=search,
        watched=watched,
        personal_library=personal_library,
        include_media=include_media,
        in_wishlist=in_wishlist,
        availability=availability,
        genre=genre,
        personal_rating_min=personal_rating_min,
        personal_rating_max=personal_rating_max,
        has_personal_rating=has_personal_rating,
        has_taste_tags=has_taste_tags,
        tag_code=tag_code,
        sort=sort,
    )


@router.post(
    "/import",
    response_model=MovieRead,
    response_model_by_alias=True,
    status_code=201,
)
def import_movie(
    payload: MovieDraftImportRequest,
    request: Request,
    background_tasks: BackgroundTasks,
):
    try:
        movie = get_repository(request).import_draft(payload)
    except MovieAlreadyExistsError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except sqlite3.Error as error:
        logger.warning("Movie import SQLite error: %s", getattr(error, "sqlite_errorname", type(error).__name__))
        raise HTTPException(503, "Не удалось сохранить фильм в базе данных. Попробуйте ещё раз.") from error
    try:
        tmdb = TMDBClient.from_environment()
    except TMDBConfigurationError:
        return movie
    background_tasks.add_task(
        sync_movie_people,
        PeopleSynchronizer(tmdb, request.app.state.people_repository),
        movie["id"],
        movie["tmdb_id"],
    )
    return movie


@router.get(
    "/taste-tags",
    response_model=list[TasteTagRead],
    response_model_by_alias=True,
)
def list_taste_tags(request: Request):
    return get_repository(request).list_taste_tags()


@router.get("/genres", response_model=list[str])
def list_genres(request: Request, watched: bool | None = None,
                personal_library: bool = Query(False, alias="personalLibrary")):
    return get_repository(request).list_genres(watched=watched, personal_library=personal_library)


@router.get("/tmdb-genres")
def list_tmdb_genres(request: Request):
    filmography = request.app.state.filmography
    try:
        dictionaries = {}
        for media_type in ("movie", "tv"):
            localized = filmography.get_genres(media_type)
            try:
                canonical = {item["id"]: item["name"] for item in filmography.get_genres(media_type, language="en-US")}
            except TMDBAPIError:
                canonical = {}
            dictionaries[media_type] = [
                {**item, "canonicalName": canonical.get(item["id"], item["name"])} for item in localized
            ]
        return dictionaries
    except TMDBConfigurationError as error:
        raise HTTPException(status_code=503, detail="Для справочника жанров нужен доступ к TMDB") from error
    except TMDBAPIError as error:
        raise HTTPException(status_code=502, detail="Не удалось загрузить справочник жанров TMDB") from error


@router.post("/{movie_id}/credits/{credit_id}/person")
def resolve_movie_person(movie_id: int, credit_id: int, request: Request) -> dict[str, int]:
    people = request.app.state.people_repository
    credit = people.get_movie_credit(movie_id, credit_id)
    if credit is None:
        raise HTTPException(status_code=404, detail="Участник не найден в карточке фильма.")
    if credit["person_id"] is not None:
        return {"personId": credit["person_id"]}
    movie = get_repository(request).get_movie(movie_id, include_reserved=True)
    if movie is None or not movie["tmdb_id"] or "tv" in tmdb_source_types(movie):
        raise HTTPException(status_code=409, detail="Для поиска участника нужна связанная карточка фильма в TMDB.")
    try:
        tmdb = TMDBClient.from_environment()
    except (TMDBConfigurationError, ValueError) as error:
        raise HTTPException(status_code=503, detail="Проверьте настройки доступа к TMDB.") from error
    try:
        person_id = PeopleSynchronizer(tmdb, people).resolve_credit(movie_id, credit_id, movie["tmdb_id"], credit)
    except TMDBAPIError as error:
        detail = error.user_message if error.status_code in (401, 403) else "Не удалось загрузить данные участника из TMDB."
        raise HTTPException(status_code=502, detail=detail) from error
    except (AttributeError, KeyError, TypeError, ValueError) as error:
        raise HTTPException(status_code=502, detail="Не удалось обработать данные участника из TMDB.") from error
    if person_id is None:
        raise HTTPException(status_code=409, detail="Не удалось однозначно найти участника в составе фильма в TMDB.")
    return {"personId": person_id}


@router.delete("/{movie_id}/library-entry", status_code=204)
def remove_from_library(movie_id: int, request: Request):
    if not get_repository(request).remove_from_library(movie_id):
        raise HTTPException(404, "Фильм отсутствует в личной библиотеке")


@router.get(
    "/download-requests",
    response_model=list[DownloadRequestRead],
    response_model_by_alias=True,
)
def list_download_requests(request: Request):
    return get_repository(request).list_download_requests()


@router.post(
    "/download-requests",
    response_model=DownloadRequestRead,
    response_model_by_alias=True,
    status_code=201,
)
def create_download_request(payload: DownloadRequestCreate, request: Request):
    return get_repository(request).create_download_request(
        tmdb_movie_id=payload.tmdb_movie_id,
        local_movie_id=payload.local_movie_id,
        title=payload.title,
    )


@router.post(
    "/download-requests/by-tmdb",
    response_model=list[MovieDownloadResult],
    response_model_by_alias=True,
    status_code=201,
)
def create_download_requests_by_tmdb(
    payload: TMDBDownloadRequestCreate, request: Request
):
    if payload.prefer_posters and len(payload.tmdb_movie_ids) > MAX_ALBUM_FILMS:
        raise HTTPException(status_code=422, detail=f"Выберите до {MAX_ALBUM_FILMS} фильмов.")
    try:
        return request.app.state.movie_downloads.request_movies(
            payload.tmdb_movie_ids, prefer_posters=payload.prefer_posters,
        )
    except (TMDBConfigurationError, TelegramConfigurationError, MovieDownloadStorageError) as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except MovieDownloadReviewRequired as error:
        raise HTTPException(status_code=409, detail=error.detail) from error
    except PartialMovieDownloadError as error:
        detail = {"message": str(error), "deliveredTmdbIds": error.delivered_tmdb_ids} if payload.prefer_posters else str(error)
        raise HTTPException(status_code=502, detail=detail) from error
    except TMDBAPIError as error:
        logger.warning("Download request TMDB error: status=%s", error.status_code)
        raise HTTPException(status_code=404 if error.status_code == 404 else 502, detail=error.user_message) from error
    except TelegramDeliveryError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@router.post(
    "/download-requests/{tmdb_id}/review",
    response_model=MovieDownloadResult,
    response_model_by_alias=True,
)
def review_download_request(
    tmdb_id: Annotated[int, Path(gt=0)], payload: DownloadReviewRequest, request: Request,
):
    try:
        return request.app.state.movie_downloads.review_attempt(tmdb_id, payload)
    except MovieDownloadReviewRequired as error:
        raise HTTPException(status_code=409, detail=error.detail) from error
    except DownloadAttemptConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except (TMDBConfigurationError, TelegramConfigurationError, MovieDownloadStorageError) as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except TMDBAPIError as error:
        raise HTTPException(status_code=502, detail=error.user_message) from error
    except TelegramDeliveryError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@router.get(
    "/telegram-settings",
    response_model=TelegramSettingsRead,
    response_model_by_alias=True,
)
def get_telegram_settings(request: Request):
    return request.app.state.telegram_delivery.get_settings()


@router.put(
    "/telegram-settings",
    response_model=TelegramSettingsRead,
    response_model_by_alias=True,
)
def save_telegram_settings(payload: TelegramSettingsUpdate, request: Request):
    try:
        return request.app.state.telegram_delivery.save_settings(
            payload.bot_token, payload.chat_id
        )
    except TelegramConfigurationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@router.post(
    "/telegram-settings/chats",
    response_model=list[TelegramChatRead],
    response_model_by_alias=True,
)
def discover_telegram_chats(
    payload: TelegramChatDiscoveryRequest, request: Request
):
    try:
        return request.app.state.telegram_delivery.find_chats(payload.bot_token)
    except TelegramConfigurationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except TelegramDeliveryError:
        raise HTTPException(status_code=502, detail="Не удалось получить чаты Telegram") from None


@router.post(
    "/telegram-settings/recipient",
    response_model=TelegramRecipientRead,
    response_model_by_alias=True,
)
def lookup_telegram_recipient(
    payload: TelegramRecipientRequest,
    request: Request,
    draft_token: Annotated[str | None, Header(alias="X-Telegram-Bot-Token")] = None,
):
    try:
        return request.app.state.telegram_delivery.lookup_recipient(payload.chat_id, draft_token)
    except TelegramConfigurationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except TelegramDeliveryError:
        raise HTTPException(status_code=502, detail="Не удалось определить получателя") from None


@router.post(
    "/telegram-settings/test",
    response_model=TelegramTestRead,
    response_model_by_alias=True,
)
def test_telegram_settings(request: Request):
    try:
        return {"message_id": request.app.state.telegram_delivery.send_test()}
    except TelegramConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except TelegramDeliveryError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@router.get("/{movie_id}", response_model=MovieRead, response_model_by_alias=True)
def get_movie(movie_id: int, request: Request):
    movie = get_repository(request).get_movie(movie_id)
    if movie is None:
        raise HTTPException(status_code=404, detail="Movie not found")
    return movie


@router.patch(
    "/{movie_id}/user-data",
    response_model=MovieRead,
    response_model_by_alias=True,
)
def update_user_data(movie_id: int, payload: UserDataUpdate, request: Request):
    changes = payload.model_dump(exclude_unset=True)
    try:
        movie = get_repository(request).update_user_data(movie_id, changes, watch_source="manual")
    except UnknownTasteTagError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if movie is None:
        raise HTTPException(status_code=404, detail="Movie not found")
    if changes.get("watched") is True:
        request.app.state.preset_builder_jobs.wake()
    return movie
