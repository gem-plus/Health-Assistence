"""Provider-agnostic LLM layer: contracts, schemas, adapters, and fallback."""

from services.llm.contracts import (
    ErrorCategory,
    LLMRequest,
    LLMResponse,
    LLMServiceError,
    ProviderCapabilities,
    ProviderConfig,
    ProviderError,
    RETRYABLE_CATEGORIES,
)
from services.llm.schemas import (
    RESPONSE_SCHEMA_NAME,
    STRICT_RESPONSE_SCHEMA,
    SymptomChatResponse,
    SymptomSummary,
    strict_json_schema,
    strict_response_format,
    validate_structured_response,
)
from services.llm.service import LLMService, create_llm_service

__all__ = [
    "ErrorCategory",
    "LLMRequest",
    "LLMResponse",
    "LLMService",
    "LLMServiceError",
    "ProviderCapabilities",
    "ProviderConfig",
    "ProviderError",
    "RETRYABLE_CATEGORIES",
    "RESPONSE_SCHEMA_NAME",
    "STRICT_RESPONSE_SCHEMA",
    "SymptomChatResponse",
    "SymptomSummary",
    "create_llm_service",
    "strict_json_schema",
    "strict_response_format",
    "validate_structured_response",
]
