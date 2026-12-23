"""Application service for deterministic multimodal risk assessment."""

from risk.engine import AssessResult, assess as run_assess
from services.llm_client import SymptomSummary


def assess(
    image_probabilities: dict[str, float] | None,
    symptom_summary: SymptomSummary | None,
) -> AssessResult:
    """Assess screening risk deterministically from image probabilities and symptoms."""
    return run_assess(image_probabilities, symptom_summary)
