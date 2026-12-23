"""Abstract provider interface shared by all LLM adapters."""

from abc import ABC, abstractmethod
from logging import getLogger
from typing import Any, Callable

import httpx

from services.llm.contracts import (
    ErrorCategory,
    LLMRequest,
    ProviderCapabilities,
    ProviderConfig,
    ProviderError,
)

BAD_FINISH_REASONS = frozenset({"length", "content_filter"})
logger = getLogger(__name__)


def create_http_client(timeout: httpx.Timeout) -> httpx.AsyncClient:
    """Create a fresh HTTP client for one provider attempt."""
    return httpx.AsyncClient(timeout=timeout)


def safe_json(response: httpx.Response) -> object:
    """Parse an upstream JSON body, returning None when unavailable."""
    try:
        return response.json()
    except ValueError:
        return None


def error_code(payload: object) -> str | int | None:
    """Extract only the upstream error code for safe server-side diagnostics."""
    if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
        code = payload["error"].get("code")
        if isinstance(code, (str, int)) and not isinstance(code, bool):
            return code
    return None


def error_message(payload: object) -> str:
    """Extract an upstream message for local keyword classification only (never log)."""
    if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
        message = payload["error"].get("message")
        if isinstance(message, str):
            return message.casefold()
    return ""


def retry_after_seconds(response: httpx.Response) -> float | None:
    """Read a numeric Retry-After header when the provider supplies one."""
    header = response.headers.get("retry-after")
    if header is None:
        return None
    try:
        return max(0.0, float(header))
    except ValueError:
        return None


def extract_chat_completion(
    payload: object,
) -> tuple[str, dict[str, int] | None, str | None]:
    """Extract content, usage, and reported model from an OpenAI-compatible payload."""
    if not isinstance(payload, dict):
        raise ProviderError(ErrorCategory.MALFORMED_JSON)
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ProviderError(ErrorCategory.INCOMPLETE_RESPONSE)
    choice = choices[0]
    finish_reason = choice.get("finish_reason")
    if finish_reason in BAD_FINISH_REASONS:
        logger.warning("llm_bad_finish_reason finish_reason=%s", finish_reason)
        raise ProviderError(ErrorCategory.INCOMPLETE_RESPONSE)
    message = choice.get("message")
    if not isinstance(message, dict):
        raise ProviderError(ErrorCategory.INCOMPLETE_RESPONSE)
    if message.get("refusal"):
        raise ProviderError(ErrorCategory.INCOMPLETE_RESPONSE)
    content = message.get("content")
    if not isinstance(content, str) or not content.strip():
        raise ProviderError(ErrorCategory.INCOMPLETE_RESPONSE)
    raw_usage = payload.get("usage")
    usage: dict[str, int] | None = None
    if isinstance(raw_usage, dict):
        usage = {
            key: value
            for key, value in raw_usage.items()
            if isinstance(value, int) and not isinstance(value, bool)
        }
    reported_model = payload.get("model")
    return content, usage, reported_model if isinstance(reported_model, str) else None


class LLMProvider(ABC):
    """One provider adapter: auth, endpoint, formatting, extraction, and errors."""

    name: str
    capabilities: ProviderCapabilities

    def __init__(
        self,
        config: ProviderConfig,
        client_factory: Callable[[httpx.Timeout], httpx.AsyncClient] = create_http_client,
    ) -> None:
        self.config = config
        self._client_factory = client_factory

    @property
    def endpoint(self) -> str:
        """Provider chat-completions endpoint."""
        return f"{self.config.base_url.rstrip('/')}/chat/completions"

    @property
    def headers(self) -> dict[str, str]:
        """Provider authentication headers."""
        return {"Authorization": f"Bearer {self.config.api_key}"}

    @abstractmethod
    def build_body(self, request: LLMRequest) -> dict[str, Any]:
        """Format the provider-specific completion request body."""

    @abstractmethod
    def extract_content(
        self, payload: object
    ) -> tuple[str, dict[str, int] | None, str | None]:
        """Extract (content, usage, reported_model) from the provider response."""

    @abstractmethod
    def classify_error(self, status_code: int, payload: object) -> ErrorCategory:
        """Classify an HTTP error status without leaking provider messages."""

    async def complete(
        self, request: LLMRequest, *, timeout: float
    ) -> tuple[str, dict[str, int] | None, str | None]:
        """Execute one completion request and return standardized raw output."""
        body = self.build_body(request)
        try:
            async with self._client_factory(httpx.Timeout(timeout)) as client:
                response = await client.post(
                    self.endpoint, headers=self.headers, json=body
                )
                status_code = response.status_code
                if status_code >= 400:
                    payload = safe_json(response)
                    raise ProviderError(
                        self.classify_error(status_code, payload),
                        status_code=status_code,
                        error_code=error_code(payload),
                        retry_after=retry_after_seconds(response),
                    )
                return self.extract_content(response.json())
        except ProviderError:
            raise
        except httpx.TimeoutException as error:
            raise ProviderError(ErrorCategory.TIMEOUT) from error
        except httpx.HTTPError as error:
            raise ProviderError(ErrorCategory.CONNECTION) from error
        except (ValueError, TypeError) as error:
            raise ProviderError(ErrorCategory.MALFORMED_JSON) from error
