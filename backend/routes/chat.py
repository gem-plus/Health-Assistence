"""Stateless route for non-diagnostic symptom intake."""

from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from controllers import chat_controller
from services.llm_client import SymptomChatResponse

router = APIRouter(prefix="/chat", tags=["chat"])


class ChatMessage(BaseModel):
    """One frontend-supplied message in the stateless conversation."""

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class ChatRequest(BaseModel):
    """The complete conversation submitted by the frontend for one turn."""

    messages: list[ChatMessage] = Field(min_length=1, max_length=20)


@router.post("", response_model=SymptomChatResponse)
async def chat(request: ChatRequest) -> SymptomChatResponse:
    """Collect symptom information without persisting the submitted conversation."""
    return await chat_controller.handle_chat(request)
