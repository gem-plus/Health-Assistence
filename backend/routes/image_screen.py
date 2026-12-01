"""Routes that proxy image screening requests to the model service."""

import httpx
from fastapi import APIRouter, File, HTTPException, UploadFile, status
from pydantic import BaseModel

from settings import get_settings

router = APIRouter(prefix="/image-screen", tags=["image-screen"])

MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024
MODEL_CLASSES = ("akiec", "bcc", "bkl", "df", "mel", "nv", "vasc")
SUPPORTED_CONTENT_TYPES = {"image/jpeg", "image/png"}
JPEG_SIGNATURE = b"\xff\xd8\xff"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


class ImageScreenResponse(BaseModel):
    """Image-classification probabilities returned by the model service."""

    probabilities: dict[str, float]
    top_class: str


def create_model_service_client(timeout: httpx.Timeout) -> httpx.AsyncClient:
    """Create the HTTP client used for the external model-service request."""
    return httpx.AsyncClient(timeout=timeout)


def _is_valid_image(content: bytes, content_type: str | None) -> bool:
    """Confirm that both the declared type and file signature are supported."""
    if content_type == "image/jpeg":
        return content.startswith(JPEG_SIGNATURE)
    if content_type == "image/png":
        return content.startswith(PNG_SIGNATURE)
    return False


def parse_model_response(payload: object) -> ImageScreenResponse:
    """Validate the fixed external model-service response contract."""
    if not isinstance(payload, dict):
        raise ValueError("Response body is not an object.")

    raw_probabilities = payload.get("probabilities")
    if not isinstance(raw_probabilities, dict) or set(raw_probabilities) != set(
        MODEL_CLASSES
    ):
        raise ValueError("Response does not contain the expected class probabilities.")

    try:
        probabilities = {
            class_name: float(raw_probabilities[class_name])
            for class_name in MODEL_CLASSES
        }
    except (TypeError, ValueError) as error:
        raise ValueError("Response contains invalid probability values.") from error

    if any(not 0 <= probability <= 1 for probability in probabilities.values()):
        raise ValueError("Response contains probabilities outside the valid range.")

    top_class = max(MODEL_CLASSES, key=probabilities.__getitem__)
    return ImageScreenResponse(probabilities=probabilities, top_class=top_class)


async def request_prediction(
    *,
    model_service_url: str,
    model_service_api_key: str,
    filename: str,
    content: bytes,
    content_type: str,
) -> ImageScreenResponse:
    """Call the external service, retrying once only for timeout or HTTP 503."""
    endpoint = f"{model_service_url.rstrip('/')}/predict"
    timeout = httpx.Timeout(90.0)

    async with create_model_service_client(timeout) as client:
        for attempt in range(2):
            try:

                response = await client.post(
                    endpoint,
                    headers={"Authorization": f"Bearer {model_service_api_key}"},
                    files={"file": (filename, content, content_type)},
                )
				
            except httpx.TimeoutException as error:
                if attempt == 0:
                    continue
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="The model service timed out. Please try again shortly.",
                ) from error
            except httpx.RequestError as error:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="The model service could not be reached. Please try again shortly.",
                ) from error

            if response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE:
                if attempt == 0:
                    continue
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="The model service is temporarily unavailable. Please try again shortly.",
                )

            if response.is_error:
                raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="The model service returned an unexpected response.",
            )

            try:
                return parse_model_response(response.json())
            except (ValueError, TypeError) as error:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="The model service returned an invalid response.",
                ) from error

    raise AssertionError("Prediction request did not return or raise an error.")


@router.post("", response_model=ImageScreenResponse)
async def image_screen(file: UploadFile = File(...)) -> ImageScreenResponse:
    """Validate an image upload and return model-service probabilities."""
    if file.content_type not in SUPPORTED_CONTENT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Only JPEG and PNG image uploads are supported.",
        )

    content = await file.read(MAX_IMAGE_SIZE_BYTES + 1)
    if len(content) > MAX_IMAGE_SIZE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Image uploads must be 5 MB or smaller.",
        )

    if not _is_valid_image(content, file.content_type):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The upload content does not match its declared JPEG or PNG type.",
        )

    settings = get_settings()
    model_service_url = settings.model_service_url
    model_service_api_key = settings.model_service_api_key
    if not model_service_url or not model_service_api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Image screening is not configured yet.",
        )

    return await request_prediction(
        model_service_url=model_service_url,
        model_service_api_key=model_service_api_key,
        filename=file.filename or "image-upload",
        content=content,
        content_type=file.content_type,
    )
