"""Application exceptions and the shared API error response shape."""

from typing import Any

from fastapi.responses import JSONResponse

UPSTREAM_PROVIDER_MESSAGE = (
    "The screening service is temporarily unavailable. Please try again shortly."
)
SERVICE_UNAVAILABLE_MESSAGE = "The service is temporarily unavailable."
INTERNAL_SERVER_ERROR_MESSAGE = "An unexpected error occurred. Please try again shortly."


class AppException(Exception):
    """Expected application failure with a safe, predictable API representation."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: Any = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


class ValidationException(AppException):
    """Request content failed application-level validation."""

    def __init__(self, message: str = "Please check the submitted information.") -> None:
        super().__init__(422, "VALIDATION_ERROR", message)


class LLMServiceException(AppException):
    """An upstream LLM or screening model provider could not produce a usable result."""

    def __init__(self, message: str = UPSTREAM_PROVIDER_MESSAGE) -> None:
        super().__init__(502, "LLM_PROVIDER_ERROR", message)


class ServiceUnavailableException(AppException):
    """A required external service is unavailable or not configured."""

    def __init__(self, message: str = SERVICE_UNAVAILABLE_MESSAGE) -> None:
        super().__init__(503, "SERVICE_UNAVAILABLE", message)


class ServiceTimeoutException(AppException):
    """An upstream service timed out."""

    def __init__(self, message: str = "The upstream service timed out. Please try again shortly.") -> None:
        super().__init__(504, "SERVICE_TIMEOUT", message)


def error_response(
    status_code: int,
    code: str,
    message: str,
    details: Any = None,
) -> JSONResponse:
    """Build the single frontend-facing error envelope."""
    return JSONResponse(
        status_code=status_code,
        content={
            "success": False,
            "error": {"code": code, "message": message, "details": details},
        },
    )
