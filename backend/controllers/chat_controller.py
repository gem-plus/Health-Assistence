"""Chat endpoint orchestration."""

from typing import TYPE_CHECKING

from core.exceptions import LLMServiceException, ValidationException
from services import chat_service
from services.llm_client import GENERIC_UPSTREAM_MESSAGE, LLMServiceError, SymptomChatResponse

if TYPE_CHECKING:
    from routes.chat import ChatRequest


async def handle_chat(request: "ChatRequest") -> SymptomChatResponse:
    """Validate endpoint-level message order and translate upstream failures."""
    if request.messages[-1].role != "user":
        raise ValidationException("The last message must be from the user.")

    try:
        return await chat_service.process_chat(
            [message.model_dump() for message in request.messages]
        )
    except LLMServiceError as error:
        raise LLMServiceException(GENERIC_UPSTREAM_MESSAGE) from error
