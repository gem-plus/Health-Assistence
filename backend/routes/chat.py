"""Stateless routes for non-diagnostic symptom intake."""

from typing import Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from services.llm_client import (
    GENERIC_UPSTREAM_MESSAGE,
    LLMServiceError,
    SymptomChatResponse,
    SymptomSummary,
    request_symptom_intake,
)

router = APIRouter(prefix="/chat", tags=["chat"])

EMERGENCY_PHRASES: dict[str, tuple[str, ...]] = {
    "chest pain": ("chest pain",),
    "trouble breathing": ("trouble breathing", "difficulty breathing", "can't breathe"),
    "severe bleeding": ("severe bleeding", "bleeding that won't stop", "bleeding wont stop"),
    "loss of consciousness": ("loss of consciousness", "passed out", "unconscious"),
    "thoughts of self-harm": ("thoughts of self-harm", "thoughts of self harm", "suicidal"),
}
EMERGENCY_REPLY = (
    "Please contact emergency services or a doctor immediately. "
    "This basic safety check is not a complete triage system."
)


class ChatMessage(BaseModel):
    """One frontend-supplied message in the stateless conversation."""

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class ChatRequest(BaseModel):
    """The complete conversation submitted by the frontend for one turn."""

    messages: list[ChatMessage] = Field(min_length=1, max_length=20)


def _emergency_category(message: str) -> str | None:
    """Check a small safety net before calling the LLM; it is not complete triage."""
    lower_message = message.casefold()
    for category, phrases in EMERGENCY_PHRASES.items():
        if any(phrase in lower_message for phrase in phrases):
            return category
    return None


@router.post("", response_model=SymptomChatResponse)
async def chat(request: ChatRequest) -> SymptomChatResponse:
    """Collect symptom information without persisting the submitted conversation."""
    if request.messages[-1].role != "user":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The last message must be from the user.",
        )

    emergency_category = _emergency_category(request.messages[-1].content)
    if emergency_category:
        return SymptomChatResponse(
            reply=EMERGENCY_REPLY,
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
                red_flags=[emergency_category],
            ),
        )

    try:
        return await request_symptom_intake(
            [message.model_dump() for message in request.messages]
        )
    except LLMServiceError as error:
        print(
            "Symptom intake failed:",
            repr(error.__cause__),
        )
    
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=GENERIC_UPSTREAM_MESSAGE,
        ) from error