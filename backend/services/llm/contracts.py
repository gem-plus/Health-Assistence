"""Provider-agnostic contracts for LLM requests, responses, and errors."""

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel


class ErrorCategory(str, Enum):
    """Classification of failures across provider adapters."""

    CONNECTION = "connection"
    TIMEOUT = "timeout"
    RATE_LIMIT = "rate_limit"
    SERVER_ERROR = "server_error"
    MALFORMED_JSON = "malformed_json"
    VALIDATION_ERROR = "validation_error"
    INCOMPLETE_RESPONSE = "incomplete_response"
    UNSUPPORTED_SCHEMA = "unsupported_schema"
    AUTH = "auth"
    CONFIGURATION = "configuration"
    BAD_REQUEST = "bad_request"


RETRYABLE_CATEGORIES = frozenset(
    {
        ErrorCategory.CONNECTION,
        ErrorCategory.TIMEOUT,
        ErrorCategory.RATE_LIMIT,
        ErrorCategory.SERVER_ERROR,
        ErrorCategory.MALFORMED_JSON,
        ErrorCategory.VALIDATION_ERROR,
        ErrorCategory.INCOMPLETE_RESPONSE,
        ErrorCategory.UNSUPPORTED_SCHEMA,
    }
)


@dataclass(frozen=True)
class ProviderConfig:
    """Environment-derived configuration for one provider/model entry."""

    name: str
    api_key: str | None
    base_url: str
    model: str
    timeout_seconds: float = 30.0
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class ProviderCapabilities:
    """Structured-output features supported by a provider adapter/model."""

    json_mode: bool = True
    strict_json_schema: bool = False
    required_fields: bool = False
    nullable_fields: bool = False
    nested_objects: bool = False
    additional_properties_false: bool = False
    supports_temperature: bool = True
    supports_max_tokens: bool = True


@dataclass(frozen=True)
class LLMRequest:
    """Immutable logical request shared unchanged across every provider attempt."""

    messages: tuple[dict[str, str], ...]
    response_schema: dict[str, Any]
    response_model: type[BaseModel]
    schema_name: str
    request_id: str
    temperature: float = 0.2
    max_tokens: int = 2048


@dataclass(frozen=True)
class LLMResponse:
    """Standardized, validated result returned to the application layer."""

    data: BaseModel
    provider: str
    model: str
    duration_ms: int
    usage: dict[str, int] | None
    attempt: int
    is_fallback: bool
    validation_status: Literal["passed"] = "passed"


class ProviderError(Exception):
    """Classified provider failure carrying only safe diagnostic metadata."""

    def __init__(
        self,
        category: ErrorCategory,
        *,
        status_code: int | None = None,
        error_code: str | int | None = None,
        retry_after: float | None = None,
    ) -> None:
        super().__init__(category.value)
        self.category = category
        self.status_code = status_code
        self.error_code = error_code
        self.retry_after = retry_after


class LLMServiceError(Exception):
    """Safe error boundary for failures from the LLM provider chain."""
