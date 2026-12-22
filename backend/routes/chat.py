"""Stateless routes for non-diagnostic symptom intake."""

import re
from typing import Literal
import unicodedata

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from services.llm_client import (
    GENERIC_UPSTREAM_MESSAGE,
    LLMServiceError,
    SymptomChatResponse,
    SymptomSummary,
    request_symptom_intake,
)
from settings import get_settings

router = APIRouter(prefix="/chat", tags=["chat"])

# Basic safety net, not complete triage.
# Substring matching on normalized and space-removed text favors sensitivity over
# precision and may occasionally produce false positives on non-medical phrasing.
EMERGENCY_PHRASES: dict[str, tuple[str, ...]] = {
    "chest pain": (
        "chest pain",
        "crushing chest",
        "heart attack",
    ),
    "trouble breathing": (
        "trouble breathing",
        "difficulty breathing",
        "can't breathe",
        "cant breathe",
        "shortness of breath",
    ),
    "severe bleeding": (
        "severe bleeding",
        "bleeding that won't stop",
        "bleeding wont stop",
        "coughing blood",
    ),
    "loss of consciousness": (
        "loss of consciousness",
        "passed out",
        "unconscious",
    ),
    "thoughts of self-harm": (
        "thoughts of self-harm",
        "thoughts of self harm",
        "suicidal",
    ),
}
EMERGENCY_REPLY_TEMPLATE = (
    "Please contact emergency services ({emergency_number}) or go to the nearest "
    "emergency department immediately. Do not wait for this tool to assess your symptoms. "
    "This tool is a screening aid only and is not a diagnosis or complete triage system."
)


class ChatMessage(BaseModel):
    """One frontend-supplied message in the stateless conversation."""

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class ChatRequest(BaseModel):
    """The complete conversation submitted by the frontend for one turn."""

    messages: list[ChatMessage] = Field(min_length=1, max_length=20)


def _normalize_text(text: str) -> str:
    """Lowercase, strip accents, replace punctuation with spaces, collapse whitespace."""
    decomposed = unicodedata.normalize("NFKD", text)
    without_accents = "".join(
        char for char in decomposed if not unicodedata.combining(char)
    )
    lowered = without_accents.casefold()
    without_punct = re.sub(r"[^\w\s]", " ", lowered, flags=re.UNICODE)
    without_punct = without_punct.replace("_", " ")
    return " ".join(without_punct.split())


def _emergency_reply() -> str:
    """Return the fixed emergency reply with the configured emergency number text."""
    return EMERGENCY_REPLY_TEMPLATE.format(
        emergency_number=get_settings().emergency_number_text
    )


def _emergency_categories_in_text(text: str) -> list[str]:
    """Match emergency phrases against normalized and space-removed user text.

    This is a basic safety net, not complete triage.
    """
    normalized = _normalize_text(text)
    collapsed = normalized.replace(" ", "")
    matched: list[str] = []
    for category, phrases in EMERGENCY_PHRASES.items():
        for phrase in phrases:
            phrase_normalized = _normalize_text(phrase)
            phrase_collapsed = phrase_normalized.replace(" ", "")
            if phrase_normalized in normalized or phrase_collapsed in collapsed:
                matched.append(category)
                break
    return matched


def _matched_emergency_categories(messages: list[ChatMessage]) -> list[str]:
    """Check all user messages in the conversation for emergency phrases."""
    matched: list[str] = []
    for message in messages:
        if message.role != "user":
            continue
        for category in _emergency_categories_in_text(message.content):
            if category not in matched:
                matched.append(category)
    return matched


def _has_emergency_red_flag(summary: SymptomSummary | None) -> bool:
    """Return True if an LLM symptom summary contains an emergency category red flag."""
    if summary is None or not summary.red_flags:
        return False
    normalized_categories = {_normalize_text(cat) for cat in EMERGENCY_PHRASES}
    for flag in summary.red_flags:
        normalized_flag = _normalize_text(flag)
        if normalized_flag in normalized_categories:
            return True
        if _emergency_categories_in_text(flag):
            return True
    return False


@router.post("", response_model=SymptomChatResponse)
async def chat(request: ChatRequest) -> SymptomChatResponse:
    """Collect symptom information without persisting the submitted conversation."""
    if request.messages[-1].role != "user":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The last message must be from the user.",
        )

    matched_categories = _matched_emergency_categories(request.messages)
    if matched_categories:
        return SymptomChatResponse(
            reply=_emergency_reply(),
            needs_more_info=False,
            symptom_summary=SymptomSummary(
                primary_symptoms=[],
                body_location=None,
                duration=None,
                onset=None,
                severity=None,
                recent_change=None,
                bleeding_or_ulceration=None,
                itching_or_pain=None,
                red_flags=matched_categories,
            ),
        )

    try:
        response = await request_symptom_intake(
            [message.model_dump() for message in request.messages]
        )
    except LLMServiceError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=GENERIC_UPSTREAM_MESSAGE,
        ) from error

    if _has_emergency_red_flag(response.symptom_summary):
        return response.model_copy(update={"reply": _emergency_reply()})

    return response