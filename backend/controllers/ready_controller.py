"""Readiness endpoint orchestration."""

from core.exceptions import ServiceUnavailableException
from services import ready_service
from services.ready_service import ReadyResponse
from settings import get_settings


async def handle_ready() -> ReadyResponse:
    """Return readiness when all configured dependencies are healthy."""
    result = await ready_service.check_ready(get_settings())
    if result.status != "ok":
        raise ServiceUnavailableException("The service is not ready yet.")
    return result
