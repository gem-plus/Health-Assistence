"""Image upload validation and model-service proxy (no FastAPI dependencies)."""

import httpx
from pydantic import BaseModel

from core.exceptions import (
    AppException,
    LLMServiceException,
    ServiceTimeoutException,
    ServiceUnavailableException,
    ValidationException,
)
from settings import get_settings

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
                raise ServiceTimeoutException(
                    "The model service timed out. Please try again shortly."
                ) from error
            except httpx.RequestError as error:
                raise LLMServiceException(
                    "The model service could not be reached. Please try again shortly."
                ) from error

            if response.status_code == 503:
                if attempt == 0:
                    continue
                raise LLMServiceException(
                    "The model service is temporarily unavailable. Please try again shortly."
                )

            if response.is_error:
                raise LLMServiceException("The model service returned an unexpected response.")

            try:
                return parse_model_response(response.json())
            except (ValueError, TypeError) as error:
                raise LLMServiceException(
                    "The model service returned an invalid response."
                ) from error

    raise AssertionError("Prediction request did not return or raise an error.")


async def screen_image(
    *,
    content: bytes,
    content_type: str | None,
    filename: str,
) -> ImageScreenResponse:
    """Validate the upload and return model-service probabilities."""
    if content_type not in SUPPORTED_CONTENT_TYPES:
        raise AppException(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Only JPEG and PNG image uploads are supported.",
        )

    if len(content) > MAX_IMAGE_SIZE_BYTES:
        raise AppException(
            413,
            "BAD_REQUEST",
            "Image uploads must be 5 MB or smaller.",
        )

    if not _is_valid_image(content, content_type):
        raise ValidationException(
            "The upload content does not match its declared JPEG or PNG type."
        )

    settings = get_settings()
    model_service_url = settings.model_service_url
    model_service_api_key = settings.model_service_api_key
    if not model_service_url or not model_service_api_key:
        raise ServiceUnavailableException("Image screening is not configured yet.")

    return await request_prediction(
        model_service_url=model_service_url,
        model_service_api_key=model_service_api_key,
        filename=filename,
        content=content,
        content_type=content_type,
    )
