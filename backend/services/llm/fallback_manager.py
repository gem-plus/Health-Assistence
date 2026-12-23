"""Centralized retry, provider fallback, and safe diagnostics."""

import asyncio
from logging import getLogger
import random
from time import perf_counter
from typing import Callable

import httpx

from services.llm.base import create_http_client
from services.llm.capabilities import provider_supports_schema
from services.llm.contracts import (
    ErrorCategory,
    LLMRequest,
    LLMResponse,
    LLMServiceError,
    ProviderConfig,
    ProviderError,
    RETRYABLE_CATEGORIES,
)
from services.llm.registry import build_provider
from services.llm.schemas import validate_structured_response

logger = getLogger(__name__)


class ProviderFallbackManager:
    """Execute one logical LLM request across an ordered provider chain."""

    def __init__(
        self,
        configs: tuple[ProviderConfig, ...],
        *,
        max_attempts_per_provider: int = 2,
        max_fallback_attempts: int = 1,
        fallback_enabled: bool = True,
        total_deadline_seconds: float = 75.0,
        backoff_base_seconds: float = 5.0,
        backoff_max_seconds: float = 15.0,
        backoff_jitter_seconds: float = 0.5,
        client_factory: Callable[[httpx.Timeout], httpx.AsyncClient] = create_http_client,
    ) -> None:
        self.configs = tuple(configs)
        self.max_attempts_per_provider = max(1, max_attempts_per_provider)
        self.max_fallback_attempts = max(1, max_fallback_attempts)
        self.fallback_enabled = fallback_enabled
        self.total_deadline_seconds = total_deadline_seconds
        self.backoff_base_seconds = backoff_base_seconds
        self.backoff_max_seconds = backoff_max_seconds
        self.backoff_jitter_seconds = backoff_jitter_seconds
        self.client_factory = client_factory

    def _log(self, event: str, *, level: str = "info", **fields: object) -> None:
        """Emit structured key=value diagnostics without private user data."""
        pairs = " ".join(f"{key}={value}" for key, value in fields.items() if value is not None)
        getattr(logger, level)("llm_%s %s", event, pairs)

    def _backoff_delay(self, attempt: int, retry_after: float | None) -> float:
        base = min(
            self.backoff_base_seconds * (2 ** (attempt - 1)),
            self.backoff_max_seconds,
        )
        jitter = random.uniform(0, self.backoff_jitter_seconds)
        delay = base + jitter
        if retry_after is not None:
            delay = max(delay, retry_after)
        return delay

    async def complete(self, request: LLMRequest) -> LLMResponse:
        """Return the first validated response from the configured provider chain."""
        if not self.configs:
            self._log(
                "request_failed",
                level="error",
                request_id=request.request_id,
                failure_category=ErrorCategory.CONFIGURATION.value,
            )
            raise LLMServiceError

        primary_provider = self.configs[0].name
        deadline = perf_counter() + self.total_deadline_seconds
        blocked_keys: set[str] = set()
        global_attempt = 0

        self._log(
            "primary_selected",
            request_id=request.request_id,
            primary_provider=primary_provider,
            fallback_enabled=self.fallback_enabled,
            chain_size=len(self.configs),
        )

        for chain_index, config in enumerate(self.configs):
            is_fallback = chain_index > 0
            if is_fallback and not self.fallback_enabled:
                break

            if not config.api_key or not config.base_url or not config.model:
                # Invalid system configuration must not trigger silent fallback.
                self._log(
                    "configuration_error",
                    level="error",
                    request_id=request.request_id,
                    provider=config.name,
                    failure_category=ErrorCategory.CONFIGURATION.value,
                )
                raise LLMServiceError

            if config.api_key in blocked_keys:
                # The same credential already failed auth elsewhere: not independent.
                continue

            try:
                adapter = build_provider(config, self.client_factory)
            except ProviderError as error:
                self._log(
                    "provider_error",
                    level="error",
                    request_id=request.request_id,
                    provider=config.name,
                    failure_category=error.category.value,
                )
                raise LLMServiceError from error

            if not provider_supports_schema(adapter.capabilities, request.response_schema):
                self._log(
                    "schema_unsupported",
                    request_id=request.request_id,
                    provider=config.name,
                    model=config.model,
                    failure_category=ErrorCategory.UNSUPPORTED_SCHEMA.value,
                    is_fallback=is_fallback,
                )
                continue

            if is_fallback:
                self._log(
                    "fallback_selected",
                    request_id=request.request_id,
                    primary_provider=primary_provider,
                    provider=config.name,
                    model=config.model,
                )

            stop_chain = False
            attempts = (
                self.max_fallback_attempts if is_fallback else self.max_attempts_per_provider
            )
            attempt = 1
            while attempt <= attempts:
                remaining = deadline - perf_counter()
                if remaining <= 0:
                    self._log(
                        "deadline_exceeded",
                        request_id=request.request_id,
                        provider=config.name,
                        model=config.model,
                    )
                    raise LLMServiceError

                timeout = min(config.timeout_seconds, remaining)
                global_attempt += 1
                started_at = perf_counter()
                try:
                    content, usage, reported_model = await adapter.complete(
                        request, timeout=timeout
                    )
                    data = validate_structured_response(
                        content, request.response_model, schema=request.response_schema
                    )
                    duration_ms = round((perf_counter() - started_at) * 1000)
                    self._log(
                        "request_succeeded",
                        request_id=request.request_id,
                        provider=config.name,
                        model=reported_model or config.model,
                        attempt=global_attempt,
                        is_fallback=is_fallback,
                        validation_status="passed",
                        duration_ms=duration_ms,
                        usage_in=(usage or {}).get("prompt_tokens"),
                        usage_out=(usage or {}).get("completion_tokens"),
                    )
                    return LLMResponse(
                        data=data,
                        provider=config.name,
                        model=reported_model or config.model,
                        duration_ms=duration_ms,
                        usage=usage,
                        attempt=global_attempt,
                        is_fallback=is_fallback,
                    )
                except ProviderError as error:
                    duration_ms = round((perf_counter() - started_at) * 1000)
                    self._log(
                        "attempt_failed",
                        level="error",
                        request_id=request.request_id,
                        provider=config.name,
                        model=config.model,
                        attempt=global_attempt,
                        is_fallback=is_fallback,
                        failure_category=error.category.value,
                        status=error.status_code,
                        error_code=error.error_code,
                        duration_ms=duration_ms,
                    )
                    if error.category in (ErrorCategory.CONFIGURATION, ErrorCategory.BAD_REQUEST):
                        stop_chain = True
                        break
                    if error.category == ErrorCategory.AUTH:
                        if config.api_key:
                            blocked_keys.add(config.api_key)
                        break
                    if error.category not in RETRYABLE_CATEGORIES:
                        stop_chain = True
                        break
                    can_retry = attempt < attempts
                    if (
                        not can_retry
                        and is_fallback
                        and attempt == 1
                        and error.category == ErrorCategory.VALIDATION_ERROR
                        and error.error_code == "json_validate_failed"
                    ):
                        # One retry for provider JSON validation failures (e.g. Groq json_validate_failed),
                        # even when fallback is configured for a single attempt.
                        can_retry = True
                        attempts = attempt + 1
                    if can_retry:
                        delay = self._backoff_delay(attempt, error.retry_after)
                        remaining = deadline - perf_counter()
                        if remaining <= 0:
                            self._log(
                                "deadline_exceeded",
                                request_id=request.request_id,
                                provider=config.name,
                            )
                            raise LLMServiceError
                        await asyncio.sleep(min(delay, remaining))
                        attempt += 1
                        continue
                    break
                attempt += 1

            if stop_chain:
                break

        self._log(
            "request_failed",
            level="error",
            request_id=request.request_id,
            primary_provider=primary_provider,
            failure_category="all_providers_failed",
            attempt=global_attempt,
        )
        raise LLMServiceError
