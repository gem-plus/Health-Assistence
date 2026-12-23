"""Image-screening endpoint orchestration."""

from fastapi import UploadFile

from services import image_screen_service
from services.image_screen_service import ImageScreenResponse


async def handle_image_screen(file: UploadFile) -> ImageScreenResponse:
    """Read the bounded upload and delegate validation and prediction to the service."""
    content = await file.read(image_screen_service.MAX_IMAGE_SIZE_BYTES + 1)
    return await image_screen_service.screen_image(
        content=content,
        content_type=file.content_type,
        filename=file.filename or "image-upload",
    )
