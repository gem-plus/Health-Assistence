"""Risk-assessment endpoint orchestration."""

from typing import TYPE_CHECKING

from risk.engine import AssessResult
from services import assess_service

if TYPE_CHECKING:
    from routes.assess import AssessRequest


def handle_assess(request: "AssessRequest") -> AssessResult:
    """Pass the validated assessment payload to the application service."""
    return assess_service.assess(request.image_probabilities, request.symptom_summary)
