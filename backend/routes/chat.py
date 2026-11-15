"""Placeholder routes for symptom chat."""

from fastapi import APIRouter, HTTPException, status

router = APIRouter(prefix="/chat", tags=["chat"])


@router.post("", status_code=status.HTTP_501_NOT_IMPLEMENTED)
async def chat() -> None:
    """Reserve the symptom-chat endpoint until its external LLM integration exists."""
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Symptom chat is not implemented yet.",
    )
