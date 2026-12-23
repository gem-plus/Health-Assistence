"""Symptom-intake façade: prompt + conversation assembly over the LLM service layer.

This module owns only versioned prompt loading and conversation message assembly.
Provider selection, HTTP calls, retries/fallback, and structured-output validation
live in services/llm/. Re-exports keep existing application imports unchanged.
"""

import json
import logging
from pathlib import Path
from typing import Callable

from services.llm.contracts import (
    ErrorCategory,
    LLMResponse,
    LLMServiceError,
    ProviderError,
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

logger = logging.getLogger(__name__)

PROMPT_PATH = Path(__file__).resolve().parents[2] / "prompts" / "symptom_parser.md"
GENERIC_UPSTREAM_MESSAGE = (
    "The symptom-intake service is temporarily unavailable. Please try again shortly."
)

__all__ = [
    "ErrorCategory",
    "GENERIC_UPSTREAM_MESSAGE",
    "LLMResponse",
    "LLMService",
    "LLMServiceError",
    "PROMPT_PATH",
    "RESPONSE_SCHEMA_NAME",
    "STRICT_RESPONSE_SCHEMA",
    "SymptomChatResponse",
    "SymptomSummary",
    "create_llm_service",
    "parse_structured_response",
    "request_symptom_intake",
    "strict_json_schema",
    "strict_response_format",
]


def _system_prompt() -> str:
    """Load the versioned system prompt without incorporating user input."""
    return PROMPT_PATH.read_text(encoding="utf-8")


def parse_structured_response(content: str) -> SymptomChatResponse:
    """Validate a JSON completion against the shared strict schema and Pydantic model."""
    try:
        result = validate_structured_response(content, SymptomChatResponse)
    except ProviderError as error:
        raise LLMServiceError from error
    return result if isinstance(result, SymptomChatResponse) else SymptomChatResponse.model_validate(result)


def _assistant_history_to_json(content: str) -> str:
    """Wrap plain-text assistant history in the response JSON shape expected by the model."""
    try:
        parsed = json.loads(content)
        if isinstance(parsed, dict) and "reply" in parsed:
            return content
    except (TypeError, ValueError):
        pass
    return json.dumps(
        {
            "reply": content,
            "needs_more_info": True,
            "symptom_summary": None,
            "emergency": False,
            "emergency_categories": [],
        },
        ensure_ascii=False,
    )


def _normalize_conversation_for_llm(
    conversation: list[dict[str, str]],
) -> list[dict[str, str]]:
    """Normalize assistant turns for the provider without changing server-side logic."""
    normalized: list[dict[str, str]] = []
    for message in conversation:
        if message.get("role") == "assistant":
            normalized.append(
                {
                    **message,
                    "content": _assistant_history_to_json(message.get("content", "")),
                }
            )
        else:
            normalized.append(dict(message))
    return normalized


async def request_symptom_intake(
    conversation: list[dict[str, str]],
    extra_system_note: str | None = None,
    *,
    service_factory: Callable[[], LLMService] | None = None,
) -> SymptomChatResponse:
    """Build the symptom-intake messages and validate the LLM service response."""
    messages: list[dict[str, str]] = [
        {"role": "system", "content": _system_prompt()},
    ]
    if extra_system_note:
        messages.append({"role": "system", "content": extra_system_note})
    messages.extend(_normalize_conversation_for_llm(conversation))

    service = (service_factory or create_llm_service)()
    try:
        response = await service.complete(
            messages,
            SymptomChatResponse,
            schema_name=RESPONSE_SCHEMA_NAME,
        )
    except LLMServiceError:
        logger.error("symptom_intake_upstream_failure")
        raise
    data = response.data
    return data if isinstance(data, SymptomChatResponse) else SymptomChatResponse.model_validate(data)
