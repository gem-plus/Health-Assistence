"""Placeholder routes for combined assessments."""

from fastapi import APIRouter, HTTPException, status

router = APIRouter(prefix="/assess", tags=["assess"])


@router.post("", status_code=status.HTTP_501_NOT_IMPLEMENTED)
async def assess() -> None:
    """Reserve the assessment endpoint until signal fusion is designed."""
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Assessment is not implemented yet.",
    )
