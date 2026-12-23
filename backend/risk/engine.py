"""Deterministic, rule-based fusion engine for screening risk assessment."""

from enum import Enum

from pydantic import BaseModel

from risk import config
from services.chat_service import EMERGENCY_PHRASES
from services.llm_client import SymptomSummary


class RiskLevel(str, Enum):
    """Ordered screening risk levels from lowest to highest."""

    LOW = "low"
    MODERATE = "moderate"
    HIGH = "high"
    URGENT = "urgent"

    def _rank(self) -> int:
        return _LEVEL_ORDER[self]

    def __lt__(self, other: object) -> bool:
        if not isinstance(other, RiskLevel):
            return NotImplemented
        return self._rank() < other._rank()

    def __le__(self, other: object) -> bool:
        if not isinstance(other, RiskLevel):
            return NotImplemented
        return self._rank() <= other._rank()

    def __gt__(self, other: object) -> bool:
        if not isinstance(other, RiskLevel):
            return NotImplemented
        return self._rank() > other._rank()

    def __ge__(self, other: object) -> bool:
        if not isinstance(other, RiskLevel):
            return NotImplemented
        return self._rank() >= other._rank()


_LEVEL_ORDER: dict[RiskLevel, int] = {
    RiskLevel.LOW: 0,
    RiskLevel.MODERATE: 1,
    RiskLevel.HIGH: 2,
    RiskLevel.URGENT: 3,
}


class ImageFindings(BaseModel):
    """Structured summary of the image-classification probabilities."""

    probabilities: dict[str, float]
    top_class: str
    flagged_classes: list[str]
    uncertain: bool


class InputsUsed(BaseModel):
    """Flags indicating which screening inputs were supplied."""

    image: bool
    symptoms: bool


class AssessResult(BaseModel):
    """Combined, non-diagnostic risk assessment output."""

    risk_level: RiskLevel
    recommendation: str
    reasons: list[str]
    image_findings: ImageFindings | None
    inputs_used: InputsUsed
    disclaimer: str
    thresholds_version: str


def _evaluate_image(image_probs: dict[str, float]) -> tuple[RiskLevel, ImageFindings, list[str]]:
    """Evaluate image probabilities against configured thresholds."""
    reasons: list[str] = []
    flagged_classes: list[str] = []

    mel = image_probs["mel"]
    bcc = image_probs["bcc"]
    akiec = image_probs["akiec"]

    if mel >= config.MEL_STRONG:
        flagged_classes.append("mel")
        reasons.append(
            config.STRONG_IMAGE_REASON_TEMPLATE.format(
                score=mel,
                label=config.CLASS_DISPLAY_NAMES["mel"],
            )
        )
    elif mel >= config.MEL_FLAG:
        flagged_classes.append("mel")
        reasons.append(
            config.FLAG_IMAGE_REASON_TEMPLATE.format(
                score=mel,
                label=config.CLASS_DISPLAY_NAMES["mel"],
            )
        )

    if bcc >= config.BCC_STRONG:
        flagged_classes.append("bcc")
        reasons.append(
            config.STRONG_IMAGE_REASON_TEMPLATE.format(
                score=bcc,
                label=config.CLASS_DISPLAY_NAMES["bcc"],
            )
        )
    elif bcc >= config.BCC_FLAG:
        flagged_classes.append("bcc")
        reasons.append(
            config.FLAG_IMAGE_REASON_TEMPLATE.format(
                score=bcc,
                label=config.CLASS_DISPLAY_NAMES["bcc"],
            )
        )

    if akiec >= config.AKIEC_FLAG:
        flagged_classes.append("akiec")
        reasons.append(
            config.FLAG_IMAGE_REASON_TEMPLATE.format(
                score=akiec,
                label=config.CLASS_DISPLAY_NAMES["akiec"],
            )
        )

    if mel >= config.MEL_STRONG or bcc >= config.BCC_STRONG:
        level = RiskLevel.HIGH
    elif mel >= config.MEL_FLAG or bcc >= config.BCC_FLAG or akiec >= config.AKIEC_FLAG:
        level = RiskLevel.MODERATE
    else:
        level = RiskLevel.LOW

    top_class = max(config.MODEL_CLASSES, key=lambda cls: image_probs[cls])
    top_prob = image_probs[top_class]
    uncertain = top_prob < config.UNCERTAIN_TOP_PROB
    if uncertain:
        reasons.append(config.UNCERTAIN_IMAGE_REASON_TEMPLATE.format(score=top_prob))

    findings = ImageFindings(
        probabilities={cls: float(image_probs[cls]) for cls in config.MODEL_CLASSES},
        top_class=top_class,
        flagged_classes=flagged_classes,
        uncertain=uncertain,
    )
    return level, findings, reasons


def _evaluate_symptoms(summary: SymptomSummary) -> tuple[RiskLevel, list[str]]:
    """Evaluate structured symptom summary against screening rules."""
    reasons: list[str] = []
    emergency_flags = [
        flag for flag in summary.red_flags if flag.strip().casefold() in EMERGENCY_PHRASES
    ]

    if emergency_flags:
        reasons.append(
            config.EMERGENCY_SYMPTOM_REASON_TEMPLATE.format(
                flags=", ".join(emergency_flags)
            )
        )
        return RiskLevel.URGENT, reasons

    recent_change = summary.recent_change is True
    bleeding = summary.bleeding_or_ulceration is True
    severe = summary.severity == "severe"

    if recent_change and bleeding:
        reasons.append(config.RECENT_CHANGE_AND_BLEEDING_REASON)
        if severe:
            reasons.append(config.SEVERE_SYMPTOM_REASON)
        return RiskLevel.HIGH, reasons

    if recent_change or bleeding or severe:
        if recent_change:
            reasons.append(config.RECENT_CHANGE_REASON)
        if bleeding:
            reasons.append(config.BLEEDING_REASON)
        if severe:
            reasons.append(config.SEVERE_SYMPTOM_REASON)
        return RiskLevel.MODERATE, reasons

    return RiskLevel.LOW, reasons


def assess(
    image_probs: dict[str, float] | None,
    summary: SymptomSummary | None,
) -> AssessResult:
    """Fuse image probabilities and symptom summary into a screening risk assessment."""
    if image_probs is None and summary is None:
        raise ValueError("At least one of image_probs or summary must be provided.")

    reasons: list[str] = []
    levels: list[RiskLevel] = []
    image_findings: ImageFindings | None = None
    image_level: RiskLevel | None = None

    if image_probs is not None:
        image_level, image_findings, image_reasons = _evaluate_image(image_probs)
        levels.append(image_level)
        reasons.extend(image_reasons)

    if summary is not None:
        symptom_level, symptom_reasons = _evaluate_symptoms(summary)
        levels.append(symptom_level)
        reasons.extend(symptom_reasons)

    final_level = max(levels)

    has_corroborating_symptoms = summary is not None and (
        summary.recent_change is True or summary.bleeding_or_ulceration is True
    )
    if (
        image_level is not None
        and image_level >= RiskLevel.MODERATE
        and has_corroborating_symptoms
        and final_level < RiskLevel.URGENT
    ):
        if final_level == RiskLevel.MODERATE:
            final_level = RiskLevel.HIGH
        reasons.append(config.CORROBORATION_REASON)

    return AssessResult(
        risk_level=final_level,
        recommendation=config.RECOMMENDATIONS[final_level.value],
        reasons=reasons,
        image_findings=image_findings,
        inputs_used=InputsUsed(
            image=image_probs is not None,
            symptoms=summary is not None,
        ),
        disclaimer=config.DISCLAIMER,
        thresholds_version=config.THRESHOLDS_VERSION,
    )
