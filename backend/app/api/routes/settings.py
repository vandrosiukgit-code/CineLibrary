from fastapi import APIRouter, Body, HTTPException, Request

from app.schemas.settings import APICredentialsRead, APICredentialsUpdate
from app.services.api_credentials import APICredentialsError
from app.services.external_integrations import INTEGRATIONS


router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("/integrations")
def list_integrations(request: Request):
    return request.app.state.api_credentials.integrations()


def integration_input(provider_id: str, fields: object):
    provider = INTEGRATIONS.get(provider_id)
    if provider is None:
        raise HTTPException(404, "Неизвестный сервис")
    if not isinstance(fields, dict) or fields.keys() - {"token"}:
        raise HTTPException(422, "Проверьте поля доступа")
    token = fields.get("token", "")
    if not isinstance(token, str) or any(not 33 <= ord(char) <= 126 for char in token.strip()):
        raise HTTPException(422, "Проверьте поле ключа доступа")
    return provider, token.strip()


@router.put("/integrations/{provider_id}", status_code=204)
def update_integration(provider_id: str, request: Request, fields: object = Body()):
    provider, token = integration_input(provider_id, fields)
    try:
        request.app.state.api_credentials.save_integration(provider, token)
    except APICredentialsError as error:
        raise HTTPException(422, str(error)) from error


@router.post("/integrations/{provider_id}/check", status_code=204)
def check_integration(provider_id: str, request: Request, fields: object = Body()):
    provider, token = integration_input(provider_id, fields)
    try:
        request.app.state.api_credentials.check_integration(provider, token)
    except APICredentialsError as error:
        raise HTTPException(422, str(error)) from error


@router.get(
    "/api-credentials",
    response_model=APICredentialsRead,
    response_model_by_alias=True,
)
def get_api_credentials(request: Request):
    return request.app.state.api_credentials.get_settings()


@router.put(
    "/api-credentials",
    response_model=APICredentialsRead,
    response_model_by_alias=True,
)
def save_api_credentials(payload: APICredentialsUpdate, request: Request):
    try:
        return request.app.state.api_credentials.save(
            payload.replicate_api_token,
            payload.tmdb_read_access_token,
        )
    except APICredentialsError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
