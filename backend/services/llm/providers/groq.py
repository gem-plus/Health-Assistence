"""Groq adapter: authentication and strict JSON Schema structured outputs."""

from typing import Any

from services.llm.base import LLMProvider, extract_chat_completion
from services.llm.capabilities import schema_error_category
from services.llm.contracts import ErrorCategory, LLMRequest, ProviderCapabilities
from services.llm.schemas import strict_response_format

class GroqAdapter(LLMProvider):
    """Adapter for Groq's chat completions API."""

    name = "groq"
    # Strict mode is supported on Groq models such as openai/gpt-oss-120b.
    # Capability checks still reject incompatible configured models before use.
    capabilities = ProviderCapabilities(
        json_mode=True,
        strict_json_schema=True,
        required_fields=True,
        nullable_fields=True,
        nested_objects=True,
        additional_properties_false=True,
    )

    def build_body(self, request: LLMRequest) -> dict[str, Any]:
        body: dict[str, Any] = {
            "messages": [dict(message) for message in request.messages],
            "model": self.config.model,
            "temperature": request.temperature,
            "max_completion_tokens": request.max_tokens,
            "response_format": strict_response_format(
                request.response_schema,
                request.schema_name,
            ),
        }

        if "gpt-oss" in self.config.model.casefold():
            body["reasoning_effort"] = "low"

        return body

    def extract_content(
        self, payload: object
    ) -> tuple[str, dict[str, int] | None, str | None]:
        return extract_chat_completion(payload)

    def classify_error(self, status_code: int, payload: object) -> ErrorCategory:
        if status_code in (401, 403):
            return ErrorCategory.AUTH
        if status_code == 429:
            return ErrorCategory.RATE_LIMIT
        if status_code in (500, 502, 503, 504):
            return ErrorCategory.SERVER_ERROR
        if status_code in (400, 404):
            if isinstance(payload, dict):
                error = payload.get("error")
                if isinstance(error, dict) and error.get("code") == "json_validate_failed":
                    return ErrorCategory.VALIDATION_ERROR
            if schema_error_category(payload):
                return ErrorCategory.UNSUPPORTED_SCHEMA
            if status_code == 404:
                return ErrorCategory.UNSUPPORTED_SCHEMA
            return ErrorCategory.BAD_REQUEST
        if status_code >= 500:
            return ErrorCategory.SERVER_ERROR
        return ErrorCategory.BAD_REQUEST
