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
FOLLOWUP_LIMIT_NOTE = (
    "The follow-up limit is reached. Return needs_more_info=false and a "
    "symptom_summary now, using null for anything unknown. Do not ask another question."
)
FALLBACK_SUMMARY_REPLY = (
    "Thanks, that is enough for me to summarize. Next you can add a photo of the spot, "
    "or skip this step."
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


def _sanitize_red_flags(summary: SymptomSummary | None) -> tuple[SymptomSummary | None, list[str]]:
    """Keep only canonical emergency categories in red_flags and drop everything else."""
    if summary is None:
        return None, []
    normalized_categories = {
        _normalize_text(category): category for category in EMERGENCY_PHRASES
    }
    matched: list[str] = []
    for flag in summary.red_flags:
        normalized_flag = _normalize_text(flag)
        if normalized_flag in normalized_categories:
            canonical = normalized_categories[normalized_flag]
            if canonical not in matched:
                matched.append(canonical)
            continue
        for category in _emergency_categories_in_text(flag):
            if category not in matched:
                matched.append(category)
    return summary.model_copy(update={"red_flags": matched}), matched


def _empty_summary() -> SymptomSummary:
    """Build a neutral empty summary used when the follow-up limit fallback fires."""
    return SymptomSummary(
        primary_symptoms=[],
        body_location=None,
        duration=None,
        onset=None,
        severity=None,
        recent_change=None,
        bleeding_or_ulceration=None,
        itching_or_pain=None,
        red_flags=[],
        concerns=[],
    )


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
            emergency=True,
            emergency_categories=matched_categories,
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
                concerns=[],
            ),
        )

    assistant_turns = sum(1 for message in request.messages if message.role == "assistant")
    limit_reached = assistant_turns >= get_settings().max_followup_questions
    extra_system_note = FOLLOWUP_LIMIT_NOTE if limit_reached else None
    conversation = [message.model_dump() for message in request.messages]

    try:
        response = await request_symptom_intake(
            conversation,
            extra_system_note=extra_system_note,
        )
    except LLMServiceError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=GENERIC_UPSTREAM_MESSAGE,
        ) from error

    if limit_reached and (response.needs_more_info or response.symptom_summary is None):
        try:
            response = await request_symptom_intake(
                conversation,
                extra_system_note=FOLLOWUP_LIMIT_NOTE,
            )
        except LLMServiceError:
            return SymptomChatResponse(
                reply=FALLBACK_SUMMARY_REPLY,
                needs_more_info=False,
                emergency=False,
                emergency_categories=[],
                symptom_summary=_empty_summary(),
            )
        if response.needs_more_info or response.symptom_summary is None:
            return SymptomChatResponse(
                reply=FALLBACK_SUMMARY_REPLY,
                needs_more_info=False,
                emergency=False,
                emergency_categories=[],
                symptom_summary=_empty_summary(),
            )

    sanitized_summary, llm_emergency_categories = _sanitize_red_flags(
        response.symptom_summary
    )
    if llm_emergency_categories:
        return response.model_copy(
            update={
                "reply": _emergency_reply(),
                "emergency": True,
                "emergency_categories": llm_emergency_categories,
                "symptom_summary": sanitized_summary,
            }
        )

    return response.model_copy(
        update={
            "emergency": False,
            "emergency_categories": [],
            "symptom_summary": sanitized_summary,
        }
    )