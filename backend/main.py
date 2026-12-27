"""FastAPI application entry point and centralized error handling."""

import logging
import uuid

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from starlette.exceptions import HTTPException as StarletteHTTPException

from core.exceptions import (
    INTERNAL_SERVER_ERROR_MESSAGE,
    AppException,
    error_response,
)
from routes import assess, chat, image_screen, ready
from settings import get_settings

logger = logging.getLogger(__name__)

settings = get_settings()

app = FastAPI(
    title="Health Screening Assistant API",
    description="Academic screening aid API. It does not provide medical diagnoses.",
    version="0.1.0",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(chat.router)
app.include_router(image_screen.router)
app.include_router(assess.router)
app.include_router(ready.router)

# Static status → (code, safe user-facing message) map. Never echoes exception details.
_HTTP_ERROR_MAP: dict[int, tuple[str, str]] = {
    400: ("BAD_REQUEST", "The request could not be processed."),
    401: ("UNAUTHORIZED", "Authentication is required."),
    403: ("FORBIDDEN", "This request is not permitted."),
    404: ("NOT_FOUND", "The requested resource was not found."),
    405: ("BAD_REQUEST", "This method is not allowed for this endpoint."),
    413: ("BAD_REQUEST", "The uploaded file is too large."),
    415: ("UNSUPPORTED_MEDIA_TYPE", "Only JPEG and PNG image uploads are supported."),
    422: ("VALIDATION_ERROR", "Please check the submitted information."),
    429: ("RATE_LIMITED", "Too many requests. Please try again shortly."),
    500: ("INTERNAL_SERVER_ERROR", INTERNAL_SERVER_ERROR_MESSAGE),
    502: (
        "LLM_PROVIDER_ERROR",
        "The screening service is temporarily unavailable. Please try again shortly.",
    ),
    503: ("SERVICE_UNAVAILABLE", "The service is temporarily unavailable."),
    504: ("SERVICE_TIMEOUT", "The upstream service timed out. Please try again shortly."),
}

# Generic validation issues derived from error type only; never include submitted values.
_VALIDATION_ISSUES: dict[str, str] = {
    "missing": "Field is required.",
    "too_short": "Value is too short.",
    "too_long": "Value is too long.",
    "string_type": "Must be a string.",
    "list_type": "Must be a list.",
    "dict_type": "Must be an object.",
    "model_type": "Must be an object.",
    "literal_error": "Value is not allowed.",
    "int_type": "Must be an integer.",
    "float_type": "Must be a number.",
    "bool_type": "Must be a boolean.",
}


@app.exception_handler(AppException)
async def handle_app_exception(_request: Request, exc: AppException):
    """Return expected application failures using the shared error envelope."""
    return error_response(exc.status_code, exc.code, exc.message, exc.details)


@app.exception_handler(RequestValidationError)
async def handle_request_validation(_request: Request, exc: RequestValidationError):
    """Return field-level validation issues without any rejected input values."""
    fields: list[dict[str, str]] = []
    for error in exc.errors()[:10]:
        location = [str(part) for part in error.get("loc", ()) if part != "body"]
        fields.append(
            {
                "field": ".".join(location) if location else "body",
                "issue": _VALIDATION_ISSUES.get(error.get("type", ""), "Invalid value."),
            }
        )
    return error_response(
        422,
        "VALIDATION_ERROR",
        "Please check the submitted information.",
        {"fields": fields} if fields else None,
    )


@app.exception_handler(StarletteHTTPException)
async def handle_http_exception(_request: Request, exc: StarletteHTTPException):
    """Map HTTP exceptions to stable codes and fixed safe messages."""
    code, message = _HTTP_ERROR_MAP.get(
        exc.status_code,
        (
            ("BAD_REQUEST", "The request could not be processed.")
            if exc.status_code < 500
            else ("SERVICE_UNAVAILABLE", "The service is temporarily unavailable.")
        ),
    )
    return error_response(exc.status_code, code, message)


@app.exception_handler(Exception)
async def handle_unexpected_exception(request: Request, exc: Exception):
    """Log only safe metadata and return a generic 500 without leaking internals."""
    logger.error(
        "request_id=%s method=%s path=%s status_code=500 exception=%s",
        uuid.uuid4().hex,
        request.method,
        request.url.path,
        type(exc).__name__,
    )
    return error_response(500, "INTERNAL_SERVER_ERROR", INTERNAL_SERVER_ERROR_MESSAGE)


@app.get("/health", tags=["health"])
async def health_check() -> dict[str, str]:
    """Return service availability for local checks and deployment probes."""
    return {"status": "ok"}
