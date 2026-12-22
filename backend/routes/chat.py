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
    "Thanks, I have recorded your symptom details. Next you can add a photo of the spot, "
    "or skip this step."
)
INCOMPLETE_SUMMARY_REPLY_TEMPLATE = (
    "Thanks. I could not collect everything ({fields}), so the result may be less "
    "reliable. Next you can add a photo of the spot, or skip this step."
)
MAX_USER_MESSAGES_REPLY = (
    "I still need a description of a symptom. Please start over and describe what you "
    "are noticing, for example a skin spot, a rash, or pain."
)
MISSING_FIELDS_NOTE_TEMPLATE = (
    "The previous summary left required information unknown: {fields}. "
    "Ask ONE combined question to collect only those missing items, "
    "with needs_more_info=true and symptom_summary=null."
)
MISSING_FIELDS_FOLLOWUP_TEMPLATE = (
    "Could you help me fill in the remaining details: {fields}?"
)

# Trivial user turns never count as symptom descriptions or follow-up answers.
# Stored in normalized form (lowercase, accents stripped, punctuation to spaces).
TRIVIAL_MESSAGES: frozenset[str] = frozenset(
    {
        "hi",
        "hello",
        "hey",
        "hii",
        "hiya",
        "sup",
        "yo",
        "hola",
        "ok",
        "okay",
        "thanks",
        "thank you",
        "test",
        "testing",
        "who are you",
        "what can you do",
    }
)

# Required intake fields computed server-side from the final summary.
REQUIRED_FIELD_LABELS: dict[str, str] = {
    "body_location": "body location",
    "duration": "duration",
    "recent_change": "recent change",
    "bleeding_or_ulceration / itching_or_pain": "bleeding or itching",
}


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
        missing_fields=[],
    )


def _is_trivial_user_message(text: str) -> bool:
    """Detect greetings, acknowledgements, tests, and non-letter messages."""
    normalized = _normalize_text(text)
    if len(normalized) < 3 or not any(char.isalpha() for char in normalized):
        return True
    return normalized in TRIVIAL_MESSAGES


def _count_followups_asked(messages: list[ChatMessage]) -> int:
    """Count assistant messages after the first non-trivial user message."""
    for index, message in enumerate(messages):
        if message.role == "user" and not _is_trivial_user_message(message.content):
            return sum(
                1 for later in messages[index + 1 :] if later.role == "assistant"
            )
    return 0


def _is_unknown(value: object) -> bool:
    """Treat null, blank, and unknown-like strings as missing user information."""
    if value is None:
        return True
    if isinstance(value, str):
        return _normalize_text(value) in {
            "",
            "unknown",
            "not sure",
            "unsure",
            "n a",
            "na",
        }
    return False


def _missing_required_fields(summary: SymptomSummary) -> list[str]:
    """Compute missing required fields on the server, never from the LLM's claim."""
    missing = [
        field
        for field in ("body_location", "duration", "recent_change")
        if _is_unknown(getattr(summary, field))
    ]
    if _is_unknown(summary.bleeding_or_ulceration) and _is_unknown(
        summary.itching_or_pain
    ):
        missing.append("bleeding_or_ulceration / itching_or_pain")
    return missing


def _with_missing_fields(summary: SymptomSummary | None) -> SymptomSummary | None:
    """Attach server-computed missing_fields to a symptom summary."""
    if summary is None:
        return None
    return summary.model_copy(update={"missing_fields": _missing_required_fields(summary)})


def _plain_field_list(fields: list[str]) -> str:
    """Format missing field names as a readable plain-English list."""
    labels = [
        REQUIRED_FIELD_LABELS[field]
        for field in REQUIRED_FIELD_LABELS
        if field in fields
    ]
    if len(labels) <= 1:
        return labels[0] if labels else ""
    if len(labels) == 2:
        return f"{labels[0]} and {labels[1]}"
    return ", ".join(labels[:-1]) + f", and {labels[-1]}"


def _completion_reply(missing_fields: list[str]) -> str:
    """Build the server-controlled neutral completion reply."""
    if not missing_fields:
        return FALLBACK_SUMMARY_REPLY
    return INCOMPLETE_SUMMARY_REPLY_TEMPLATE.format(
        fields=_plain_field_list(missing_fields)
    )


def _followup_response(reply: str) -> SymptomChatResponse:
    """Return a neutral follow-up question with no summary."""
    return SymptomChatResponse(
        reply=reply,
        needs_more_info=True,
        symptom_summary=None,
        emergency=False,
        emergency_categories=[],
    )


def _fallback_response() -> SymptomChatResponse:
    """Return the neutral fallback completion when the cap is hit with no summary."""
    summary = _with_missing_fields(_empty_summary())
    return SymptomChatResponse(
        reply=_completion_reply(summary.missing_fields),
        needs_more_info=False,
        emergency=False,
        emergency_categories=[],
        symptom_summary=summary,
    )


async def _request_llm(
    conversation: list[dict[str, str]],
    extra_system_note: str | None = None,
) -> SymptomChatResponse:
    """Call the LLM, converting upstream failures into a generic 502."""
    try:
        return await request_symptom_intake(
            conversation,
            extra_system_note=extra_system_note,
        )
    except LLMServiceError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=GENERIC_UPSTREAM_MESSAGE,
        ) from error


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
            symptom_summary=_with_missing_fields(
                SymptomSummary(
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
                )
            ),
        )

    settings = get_settings()
    user_message_count = sum(1 for message in request.messages if message.role == "user")
    if user_message_count > settings.max_user_messages:
        return SymptomChatResponse(
            reply=MAX_USER_MESSAGES_REPLY,
            needs_more_info=False,
            emergency=False,
            emergency_categories=[],
            symptom_summary=None,
        )

    has_symptom_message = any(
        message.role == "user" and not _is_trivial_user_message(message.content)
        for message in request.messages
    )
    followups_asked = _count_followups_asked(request.messages)
    limit_reached = followups_asked >= settings.max_followup_questions
    conversation = [message.model_dump() for message in request.messages]

    response = await _request_llm(
        conversation,
        extra_system_note=FOLLOWUP_LIMIT_NOTE if limit_reached else None,
    )

    if limit_reached and (response.needs_more_info or response.symptom_summary is None):
        try:
            response = await request_symptom_intake(
                conversation,
                extra_system_note=FOLLOWUP_LIMIT_NOTE,
            )
        except LLMServiceError:
            return _fallback_response()
        if response.needs_more_info or response.symptom_summary is None:
            return _fallback_response()
    elif not limit_reached:
        if (
            not has_symptom_message
            or response.needs_more_info
            or response.symptom_summary is None
        ):
            return _followup_response(response.reply)

        missing_fields = _missing_required_fields(response.symptom_summary)
        if missing_fields:
            second_response = await _request_llm(
                conversation,
                extra_system_note=MISSING_FIELDS_NOTE_TEMPLATE.format(
                    fields=_plain_field_list(missing_fields)
                ),
            )
            if (
                second_response.needs_more_info
                or second_response.symptom_summary is None
            ):
                return _followup_response(second_response.reply)
            still_missing = _missing_required_fields(second_response.symptom_summary)
            if still_missing:
                return _followup_response(
                    MISSING_FIELDS_FOLLOWUP_TEMPLATE.format(
                        fields=_plain_field_list(still_missing)
                    )
                )
            response = second_response

    sanitized_summary, llm_emergency_categories = _sanitize_red_flags(
        response.symptom_summary
    )
    summary_with_missing = _with_missing_fields(sanitized_summary)
    if llm_emergency_categories:
        return response.model_copy(
            update={
                "reply": _emergency_reply(),
                "emergency": True,
                "emergency_categories": llm_emergency_categories,
                "symptom_summary": summary_with_missing,
            }
        )

    return response.model_copy(
        update={
            "reply": _completion_reply(summary_with_missing.missing_fields),
            "emergency": False,
            "emergency_categories": [],
            "symptom_summary": summary_with_missing,
        }
    )