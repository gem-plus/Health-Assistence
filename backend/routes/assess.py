"""Routes for rule-based multimodal risk assessment."""

import math

from fastapi import APIRouter
from pydantic import BaseModel, field_validator, model_validator

from risk import config
from risk.engine import AssessResult, assess as run_assess
from services.llm_client import SymptomSummary

router = APIRouter(prefix="/assess", tags=["assess"])


class AssessRequest(BaseModel):
    """Input payload combining optional image probabilities and symptom summary."""

    image_probabilities: dict[str, float] | None = None
    symptom_summary: SymptomSummary | None = None

    @field_validator("image_probabilities")
    @classmethod
    def validate_image_probabilities(
        cls, value: dict[str, float] | None
    ) -> dict[str, float] | None:
        """Require all 7 lesion class probabilities in [0, 1] summing near 1.0."""
        if value is None:
            return None

        expected_keys = set(config.MODEL_CLASSES)
        if set(value.keys()) != expected_keys:
            raise ValueError(
                f"image_probabilities must contain exact class keys: {config.MODEL_CLASSES}"
            )

        total = 0.0
        for class_name, prob in value.items():
            if not math.isfinite(prob) or prob < 0.0 or prob > 1.0:
                raise ValueError(
                    f"Probability for '{class_name}' must be a finite float in [0, 1]."
                )
            total += prob

        if total < config.PROB_SUM_MIN or total > config.PROB_SUM_MAX:
            raise ValueError(
                f"image_probabilities sum ({total:.4f}) must be between "
                f"{config.PROB_SUM_MIN} and {config.PROB_SUM_MAX}."
            )
        return value

    @model_validator(mode="after")
    def validate_at_least_one_input(self) -> "AssessRequest":
        """Require at least one of image_probabilities or symptom_summary."""
        if self.image_probabilities is None and self.symptom_summary is None:
            raise ValueError(
                "At least one of image_probabilities or symptom_summary must be provided."
            )
        return self


@router.post("", response_model=AssessResult)
async def assess_endpoint(request: AssessRequest) -> AssessResult:
    """Assess screening risk deterministically from image probabilities and symptoms."""
    return run_assess(request.image_probabilities, request.symptom_summary)
