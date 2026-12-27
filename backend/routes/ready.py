"""Route for downstream dependency readiness checks."""

from fastapi import APIRouter

from controllers import ready_controller
from services.ready_service import ReadyResponse

router = APIRouter(tags=["health"])


@router.get("/ready", response_model=ReadyResponse)
async def ready_check() -> ReadyResponse:
    """Return 200 only when all configured downstream dependencies are ready."""
    return await ready_controller.handle_ready()
