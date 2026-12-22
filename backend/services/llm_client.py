"""Client for the external symptom-intake LLM service."""

import asyncio
import json
import logging
from pathlib import Path
from time import perf_counter
from typing import Literal

import httpx
from pydantic import BaseModel, Field, ValidationError, model_validator

from settings import get_settings

logger = logging.getLogger(__name__)

PROMPT_PATH = Path(__file__).resolve().parents[2] / "prompts" / "symptom_parser.md"
GENERIC_UPSTREAM_MESSAGE = (
    "The symptom-intake service is temporarily unavailable. Please try again shortly."
)


class SymptomSummary(BaseModel):
    """Structured, non-diagnostic symptom information from the LLM."""

    primary_symptoms: list[str]
    body_location: str | None
    duration: str | None
    onset: Literal["sudden", "gradual"] | None
    severity: Literal["mild", "moderate", "severe"] | None
    recent_change: bool | None
    bleeding_or_ulceration: bool | None
    itching_or_pain: bool | None
    red_flags: list[str]
    concerns: list[str] = Field(default_factory=list)
    missing_fields: list[str] = Field(default_factory=list)


class SymptomChatResponse(BaseModel):
    """Validated JSON response returned by the external LLM and /chat route."""

    reply: str = Field(min_length=1, max_length=2000)
    needs_more_info: bool
    symptom_summary: SymptomSummary | None
    emergency: bool = False
    emergency_categories: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_summary_state(self) -> "SymptomChatResponse":
        """Keep the summary absent during follow-up questions.

        A null summary with needs_more_info=false is allowed only for the
        server-generated user-message safety fallback; the /chat route never
        accepts a completed summary from the LLM without a summary object.
        """
        if self.needs_more_info and self.symptom_summary is not None:
            raise ValueError("symptom_summary must be null while more information is needed")
        return self


class LLMServiceError(Exception):
    """Safe error boundary for failures from the external LLM service."""


def create_llm_client(timeout: httpx.Timeout) -> httpx.AsyncClient:
    """Create the asynchronous client used for LLM requests."""
    return httpx.AsyncClient(timeout=timeout)


def _system_prompt() -> str:
    """Load the versioned system prompt without incorporating user input."""
    return PROMPT_PATH.read_text(encoding="utf-8")


def _response_content(payload: object) -> tuple[str, str | None]:
    """Extract the first completion's JSON content and reporting model ID."""
    if not isinstance(payload, dict):
        raise ValueError("LLM response is not an object")
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ValueError("LLM response has no choices")
    message = choices[0].get("message")
    if not isinstance(message, dict):
        raise ValueError("LLM response has no message")
    content = message.get("content")
    if not isinstance(content, str) or not content.strip():
        raise ValueError("LLM response content is empty")
    model = payload.get("model")
    return content, model if isinstance(model, str) else None


async def _post_completion(
    client: httpx.AsyncClient,
    endpoint: str,
    headers: dict[str, str],
    body: dict[str, object],
) -> str:
    """Post one completion request and return its content without logging private text."""
    started_at = perf_counter()
    status_code: int | None = None
    model: str | None = None
    try:
        response = await client.post(endpoint, headers=headers, json=body)
        status_code = response.status_code
        response.raise_for_status()
        content, model = _response_content(response.json())
        return content
    except httpx.HTTPStatusError as error:
        logger.error(
            "OpenRouter HTTP error: status=%s",
            error.response.status_code,
        )
        raise LLMServiceError from error
    except (httpx.HTTPError, ValueError) as error:
        raise LLMServiceError from error
    finally:
        latency_ms = round((perf_counter() - started_at) * 1000)
        logger.info(
            "llm_completion status=%s latency_ms=%s model=%s",
            status_code,
            latency_ms,
            model,
        )


async def _request_model(
    client: httpx.AsyncClient,
    endpoint: str,
    headers: dict[str, str],
    messages: list[dict[str, str]],
    model: str,
) -> SymptomChatResponse:
    body: dict[str, object] = {
        "messages": messages,
        "model": model,
        "temperature": 0.2,
        "max_tokens": 600,
        "response_format": {"type": "json_object"},
    }
    content = await _post_completion(client, endpoint, headers, body)
    try:
        return SymptomChatResponse.model_validate(json.loads(content))
    except (json.JSONDecodeError, ValidationError) as error:
        raise LLMServiceError from error


def _log_attempt_failure(model: str, attempt: int, error: LLMServiceError) -> None:
    cause = error.__cause__ or error
    status_code = (
        cause.response.status_code if isinstance(cause, httpx.HTTPStatusError) else None
    )
    logger.error(
        "llm_attempt_failed model=%s attempt=%s error_type=%s status=%s",
        model,
        attempt,
        type(cause).__name__,
        status_code,
    )


async def request_symptom_intake(
    conversation: list[dict[str, str]],
    extra_system_note: str | None = None,
) -> SymptomChatResponse:
    """Request and validate structured symptom intake from the external LLM."""
    settings = get_settings()
    if not settings.llm_api_key or not settings.llm_model_list:
        logger.error("LLM request unavailable: API key or model configuration is missing")
        raise LLMServiceError

    endpoint = f"{settings.llm_base_url.rstrip('/')}/chat/completions"
    headers = {"Authorization": f"Bearer {settings.llm_api_key}"}
    messages: list[dict[str, str]] = [
        {"role": "system", "content": _system_prompt()},
    ]
    if extra_system_note:
        messages.append({"role": "system", "content": extra_system_note})
    messages.extend(conversation)

    async with create_llm_client(httpx.Timeout(30.0)) as client:
        for model_index, model in enumerate(settings.llm_model_list[:2]):
            attempts = 2 if model_index == 0 else 1
            for attempt in range(1, attempts + 1):
                if model_index == 0 and attempt == 2:
                    await asyncio.sleep(5)
                try:
                    return await _request_model(
                        client,
                        endpoint,
                        headers,
                        messages,
                        model,
                    )
                except LLMServiceError as error:
                    _log_attempt_failure(model, attempt, error)

    raise LLMServiceError
