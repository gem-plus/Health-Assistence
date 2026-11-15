"""Placeholder routes for image screening."""

from fastapi import APIRouter, HTTPException, status

router = APIRouter(prefix="/image-screen", tags=["image-screen"])


@router.post("", status_code=status.HTTP_501_NOT_IMPLEMENTED)
async def image_screen() -> None:
    """Reserve the image-screening endpoint until the remote model is integrated."""
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Image screening is not implemented yet.",
    )
