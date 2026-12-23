"""Route that proxies image screening requests to the model service."""

from fastapi import APIRouter, File, UploadFile

from controllers import image_screen_controller
from services.image_screen_service import ImageScreenResponse

router = APIRouter(prefix="/image-screen", tags=["image-screen"])


@router.post("", response_model=ImageScreenResponse)
async def image_screen(file: UploadFile = File(...)) -> ImageScreenResponse:
    """Validate an image upload and return model-service probabilities."""
    return await image_screen_controller.handle_image_screen(file)
