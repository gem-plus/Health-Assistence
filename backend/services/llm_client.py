"""Client for the external symptom-intake LLM service."""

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


class SymptomChatResponse(BaseModel):
    """Validated JSON response returned by the external LLM."""

    reply: str = Field(min_length=1, max_length=2000)
    needs_more_info: bool
    symptom_summary: SymptomSummary | None

    @model_validator(mode="after")
    def validate_summary_state(self) -> "SymptomChatResponse":
        """Keep the summary absent during follow-up questions and present at completion."""
        if self.needs_more_info and self.symptom_summary is not None:
            raise ValueError("symptom_summary must be null while more information is needed")
        if not self.needs_more_info and self.symptom_summary is None:
            raise ValueError("symptom_summary is required when intake is complete")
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
            "OpenRouter HTTP error: status=%s body=%s",
            error.response.status_code,
            error.response.text[:1000],
        )
        raise LLMServiceError from error
    
    except (httpx.HTTPError, ValueError) as error:
        logger.exception(
            "LLM request failed: %s",
            type(error).__name__,
        )
        raise LLMServiceError from error
    
    finally:
        latency_ms = round((perf_counter() - started_at) * 1000)
        logger.info(
            "llm_completion status=%s latency_ms=%s model=%s",
            status_code,
            latency_ms,
            model,
        )
        
async def request_symptom_intake(conversation: list[dict[str, str]]) -> SymptomChatResponse:
    """Request and validate structured symptom intake from the external LLM."""
    settings = get_settings()
    if not settings.llm_api_key or not settings.llm_model_list:
        raise LLMServiceError

    endpoint = f"{settings.llm_base_url.rstrip('/')}/chat/completions"
    headers = {"Authorization": f"Bearer {settings.llm_api_key}"}
    messages: list[dict[str, str]] = [
        {"role": "system", "content": _system_prompt()},
        *conversation,
    ]
    body: dict[str, object] = {
        "messages": messages,
        "models": settings.llm_model_list,
        "temperature": 0.2,
        "max_tokens": 600,
        "response_format": {"type": "json_object"},
    }

    async with create_llm_client(httpx.Timeout(30.0)) as client:
        for attempt in range(2):
            content = await _post_completion(client, endpoint, headers, body)
            try:
                return SymptomChatResponse.model_validate(json.loads(content))
            except (json.JSONDecodeError, ValidationError):
                if attempt == 1:
                    raise LLMServiceError
                body = {
                    **body,
                    "messages": [
                        *messages,
                        {
                            "role": "user",
                            "content": "Return valid JSON only, matching the required schema.",
                        },
                    ],
                }

    raise LLMServiceError
