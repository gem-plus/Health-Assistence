"""Provider-agnostic LLM service: takes messages + schema, returns a standardized response."""

from typing import Callable, Sequence
from uuid import uuid4

import httpx
from pydantic import BaseModel

from services.llm.base import create_http_client
from services.llm.contracts import LLMRequest, LLMResponse, ProviderConfig
from services.llm.fallback_manager import ProviderFallbackManager
from services.llm.schemas import RESPONSE_SCHEMA_NAME, strict_json_schema


class LLMService:
    """Central entry point for all LLM completions in the application."""

    def __init__(
        self,
        configs: tuple[ProviderConfig, ...],
        *,
        client_factory: Callable[[httpx.Timeout], httpx.AsyncClient] = create_http_client,
        max_attempts_per_provider: int = 2,
        max_fallback_attempts: int = 1,
        fallback_enabled: bool = True,
        total_deadline_seconds: float = 75.0,
        backoff_base_seconds: float = 5.0,
        backoff_max_seconds: float = 15.0,
        backoff_jitter_seconds: float = 0.0,
        max_tokens: int = 2048,
    ) -> None:
        self.max_tokens = max_tokens
        self._manager = ProviderFallbackManager(
            configs,
            max_attempts_per_provider=max_attempts_per_provider,
            max_fallback_attempts=max_fallback_attempts,
            fallback_enabled=fallback_enabled,
            total_deadline_seconds=total_deadline_seconds,
            backoff_base_seconds=backoff_base_seconds,
            backoff_max_seconds=backoff_max_seconds,
            backoff_jitter_seconds=backoff_jitter_seconds,
            client_factory=client_factory,
        )

    async def complete(
        self,
        messages: Sequence[dict[str, str]],
        response_model: type[BaseModel],
        *,
        schema_name: str = RESPONSE_SCHEMA_NAME,
        temperature: float = 0.2,
        max_tokens: int | None = None,
        request_id: str | None = None,
    ) -> LLMResponse:
        """Run one logical request with the same messages and schema on every attempt."""
        request = LLMRequest(
            messages=tuple(dict(message) for message in messages),
            response_schema=strict_json_schema(response_model),
            response_model=response_model,
            schema_name=schema_name,
            request_id=request_id or uuid4().hex[:12],
            temperature=temperature,
            max_tokens=self.max_tokens if max_tokens is None else max_tokens,
        )
        return await self._manager.complete(request)


def create_llm_service(
    settings: object | None = None,
    client_factory: Callable[[httpx.Timeout], httpx.AsyncClient] | None = None,
) -> LLMService:
    """Build an LLMService from environment-derived settings (dependency injection seam)."""
    if settings is None:
        from settings import get_settings

        settings = get_settings()

    return LLMService(
        settings.llm_provider_configs,  # type: ignore[attr-defined]
        client_factory=client_factory or create_http_client,
        max_attempts_per_provider=settings.llm_max_attempts,  # type: ignore[attr-defined]
        max_fallback_attempts=settings.llm_fallback_max_attempts,  # type: ignore[attr-defined]
        fallback_enabled=settings.llm_fallback_enabled,  # type: ignore[attr-defined]
        total_deadline_seconds=settings.llm_total_deadline_seconds,  # type: ignore[attr-defined]
        backoff_base_seconds=settings.llm_backoff_base_seconds,  # type: ignore[attr-defined]
        backoff_jitter_seconds=settings.llm_backoff_jitter_seconds,  # type: ignore[attr-defined]
        max_tokens=settings.llm_max_tokens,  # type: ignore[attr-defined]
    )
