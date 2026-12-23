"""Unit and integration tests for the deterministic /assess risk engine and route."""

from pathlib import Path
import sys

from fastapi.testclient import TestClient
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import app  # noqa: E402
from risk import config  # noqa: E402
from risk.engine import RiskLevel, assess  # noqa: E402
from services.chat_service import EMERGENCY_PHRASES  # noqa: E402
from services.llm_client import SymptomSummary  # noqa: E402

client = TestClient(app)

FORBIDDEN_PHRASES = (
    "benign",
    "safe",
    "harmless",
    "cancer-free",
    "no cancer",
    "don't worry",
    "nothing to worry",
    "you have",
    "diagnosed with",
)


def _probs(**overrides: float) -> dict[str, float]:
    """Build a valid 7-class probability dict with remainder assigned to nv."""
    base = {cls: 0.0 for cls in config.MODEL_CLASSES}
    base.update(overrides)
    if "nv" not in overrides:
        remaining = round(1.0 - sum(base.values()), 6)
        assert remaining >= 0.0, f"Overrides sum > 1.0: {overrides}"
        base["nv"] = remaining
    return base


def _summary(**overrides: object) -> SymptomSummary:
    """Build a SymptomSummary with neutral defaults."""
    data: dict[str, object] = {
        "primary_symptoms": [],
        "body_location": None,
        "duration": None,
        "onset": None,
        "severity": None,
        "recent_change": False,
        "bleeding_or_ulceration": False,
        "itching_or_pain": False,
        "red_flags": [],
        "concerns": [],
    }
    data.update(overrides)
    return SymptomSummary(**data)


@pytest.mark.parametrize(
    ("target_class", "threshold_name", "below_level", "at_or_above_level"),
    [
        ("mel", "MEL_FLAG", RiskLevel.LOW, RiskLevel.MODERATE),
        ("mel", "MEL_STRONG", RiskLevel.MODERATE, RiskLevel.HIGH),
        ("bcc", "BCC_FLAG", RiskLevel.LOW, RiskLevel.MODERATE),
        ("bcc", "BCC_STRONG", RiskLevel.MODERATE, RiskLevel.HIGH),
        ("akiec", "AKIEC_FLAG", RiskLevel.LOW, RiskLevel.MODERATE),
    ],
)
def test_threshold_boundaries(
    target_class: str,
    threshold_name: str,
    below_level: RiskLevel,
    at_or_above_level: RiskLevel,
) -> None:
    threshold = getattr(config, threshold_name)
    below = assess(_probs(**{target_class: round(threshold - 0.01, 4)}), None)
    at_thresh = assess(_probs(**{target_class: threshold}), None)
    above = assess(_probs(**{target_class: round(threshold + 0.01, 4)}), None)

    assert below.risk_level == below_level
    assert at_thresh.risk_level == at_or_above_level
    assert above.risk_level == at_or_above_level


def test_flag_applies_even_when_nv_is_top_class() -> None:
    result = assess(_probs(nv=0.70, mel=0.20, bkl=0.10), None)

    assert result.risk_level == RiskLevel.MODERATE
    assert result.image_findings is not None
    assert result.image_findings.top_class == "nv"
    assert "mel" in result.image_findings.flagged_classes


def test_conflicting_inputs_never_lower_level() -> None:
    low_image = _probs(nv=0.90, bkl=0.10)
    high_symptoms = _summary(recent_change=True, bleeding_or_ulceration=True)
    result_sym_high = assess(low_image, high_symptoms)
    assert result_sym_high.risk_level == RiskLevel.HIGH

    high_image = _probs(mel=0.60, nv=0.40)
    empty_symptoms = _summary()
    result_img_high = assess(high_image, empty_symptoms)
    assert result_img_high.risk_level == RiskLevel.HIGH


def test_corroboration_raises_moderate_by_one_step_capped_at_high() -> None:
    mod_image = _probs(nv=0.70, mel=0.20, bkl=0.10)
    with_change = assess(mod_image, _summary(recent_change=True))
    with_bleeding = assess(mod_image, _summary(bleeding_or_ulceration=True))

    assert with_change.risk_level == RiskLevel.HIGH
    assert with_bleeding.risk_level == RiskLevel.HIGH

    # Severe alone (without recent_change or bleeding) does not trigger corroboration.
    with_severe_only = assess(mod_image, _summary(severity="severe"))
    assert with_severe_only.risk_level == RiskLevel.MODERATE

    # Already high image stays capped at high (not urgent).
    high_image = _probs(mel=0.55, nv=0.45)
    capped = assess(high_image, _summary(recent_change=True))
    assert capped.risk_level == RiskLevel.HIGH


def test_emergency_red_flag_is_always_urgent() -> None:
    low_image = _probs(nv=0.95, bkl=0.05)

    for emergency_category in EMERGENCY_PHRASES:
        with_low_image = assess(low_image, _summary(red_flags=[emergency_category]))
        symptoms_only = assess(None, _summary(red_flags=[emergency_category]))

        assert with_low_image.risk_level == RiskLevel.URGENT
        assert symptoms_only.risk_level == RiskLevel.URGENT


def test_uncertain_image_adds_reason_and_never_lowers_level() -> None:
    # Top class is nv=0.35 (< UNCERTAIN_TOP_PROB=0.50), mel=0.20 (>= MEL_FLAG=0.15)
    uncertain_mod = _probs(nv=0.35, mel=0.20, bkl=0.25, bcc=0.10, akiec=0.10)
    result = assess(uncertain_mod, None)

    assert result.risk_level == RiskLevel.MODERATE
    assert result.image_findings is not None
    assert result.image_findings.uncertain is True
    assert any("clearer" in r.lower() or "low confidence" in r.lower() for r in result.reasons)


def test_inputs_used_for_single_and_combined_inputs() -> None:
    img_only = assess(_probs(nv=0.90, bkl=0.10), None)
    assert img_only.inputs_used.image is True
    assert img_only.inputs_used.symptoms is False
    assert img_only.image_findings is not None

    sym_only = assess(None, _summary(recent_change=True))
    assert sym_only.inputs_used.image is False
    assert sym_only.inputs_used.symptoms is True
    assert sym_only.image_findings is None
    assert sym_only.risk_level == RiskLevel.MODERATE

    both = assess(_probs(nv=0.90, bkl=0.10), _summary())
    assert both.inputs_used.image is True
    assert both.inputs_used.symptoms is True


def test_monotonicity_increasing_mel_or_bcc_never_lowers_risk() -> None:
    symptom_cases = [
        None,
        _summary(),
        _summary(recent_change=True),
        _summary(bleeding_or_ulceration=True),
        _summary(recent_change=True, bleeding_or_ulceration=True),
    ]
    grid = [0.0, 0.05, 0.14, 0.15, 0.25, 0.39, 0.40, 0.50, 0.80]

    for summary in symptom_cases:
        prev_mel_level = RiskLevel.LOW
        prev_bcc_level = RiskLevel.LOW
        for p in grid:
            mel_res = assess(_probs(mel=p), summary)
            bcc_res = assess(_probs(bcc=p), summary)
            assert mel_res.risk_level >= prev_mel_level
            assert bcc_res.risk_level >= prev_bcc_level
            prev_mel_level = mel_res.risk_level
            prev_bcc_level = bcc_res.risk_level


def test_no_forbidden_words_across_input_grid() -> None:
    prob_grid = [
        None,
        _probs(nv=0.95, bkl=0.05),
        _probs(nv=0.40, bkl=0.35, df=0.25),
        _probs(nv=0.70, mel=0.20, bkl=0.10),
        _probs(bcc=0.30, nv=0.70),
        _probs(akiec=0.35, nv=0.65),
        _probs(mel=0.55, bcc=0.30, nv=0.15),
    ]
    symptom_grid = [
        None,
        _summary(),
        _summary(severity="severe"),
        _summary(recent_change=True),
        _summary(bleeding_or_ulceration=True),
        _summary(recent_change=True, bleeding_or_ulceration=True, severity="severe"),
        _summary(
            recent_change=True,
            bleeding_or_ulceration=True,
            concerns=["recent darkening", "bleeding", "bruise pain"],
        ),
        _summary(red_flags=["chest pain"]),
    ]

    for probs in prob_grid:
        for summary in symptom_grid:
            if probs is None and summary is None:
                continue
            result = assess(probs, summary)
            texts = [result.recommendation, *result.reasons]
            for text in texts:
                lowered = text.casefold()
                for phrase in FORBIDDEN_PHRASES:
                    assert phrase not in lowered, f"Forbidden phrase {phrase!r} in {text!r}"
                assert "diagnosis" not in lowered, f"Forbidden 'diagnosis' in {text!r}"

            disclaimer_lower = result.disclaimer.casefold()
            for phrase in FORBIDDEN_PHRASES:
                assert phrase not in disclaimer_lower
            assert "not a medical diagnosis" in disclaimer_lower


def test_determinism() -> None:
    probs = _probs(nv=0.65, mel=0.20, akiec=0.15)
    summary = _summary(recent_change=True, severity="moderate")

    first = assess(probs, summary)
    second = assess(probs, summary)
    assert first == second


def test_thresholds_read_from_config(monkeypatch) -> None:
    probs = _probs(nv=0.88, mel=0.12)
    assert assess(probs, None).risk_level == RiskLevel.LOW

    monkeypatch.setattr(config, "MEL_FLAG", 0.10)
    assert assess(probs, None).risk_level == RiskLevel.MODERATE


def test_assess_route_happy_paths() -> None:
    response = client.post(
        "/assess",
        json={
            "image_probabilities": _probs(nv=0.70, mel=0.20, bkl=0.10),
            "symptom_summary": _summary(recent_change=True).model_dump(),
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["risk_level"] == "high"
    assert body["inputs_used"] == {"image": True, "symptoms": True}
    assert body["thresholds_version"] == config.THRESHOLDS_VERSION
    assert body["disclaimer"] == config.DISCLAIMER

    sym_only_resp = client.post(
        "/assess",
        json={"image_probabilities": None, "symptom_summary": _summary().model_dump()},
    )
    assert sym_only_resp.status_code == 200
    assert sym_only_resp.json()["risk_level"] == "low"
    assert sym_only_resp.json()["image_findings"] is None


def test_assess_route_validation_errors_return_422() -> None:
    # Neither input provided
    assert client.post("/assess", json={}).status_code == 422
    assert (
        client.post(
            "/assess", json={"image_probabilities": None, "symptom_summary": None}
        ).status_code
        == 422
    )

    # Missing class key
    missing_key = _probs(nv=0.90, bkl=0.10)
    missing_key.pop("vasc")
    assert client.post("/assess", json={"image_probabilities": missing_key}).status_code == 422

    # Out of range probability
    negative_prob = _probs(nv=0.90, bkl=0.10)
    negative_prob["mel"] = -0.05
    negative_prob["nv"] = 0.95
    assert client.post("/assess", json={"image_probabilities": negative_prob}).status_code == 422

    over_one = _probs(nv=0.90, bkl=0.10)
    over_one["nv"] = 1.05
    assert client.post("/assess", json={"image_probabilities": over_one}).status_code == 422

    # Bad sum (< 0.98 and > 1.02)
    low_sum = _probs(nv=0.80, bkl=0.10)
    assert client.post("/assess", json={"image_probabilities": low_sum}).status_code == 422

    high_sum = _probs(nv=0.95, bkl=0.10)
    assert client.post("/assess", json={"image_probabilities": high_sum}).status_code == 422


def test_assess_urgent_only_for_emergency_categories() -> None:
    for emergency_category in EMERGENCY_PHRASES:
        result = assess(
            None,
            _summary(
                red_flags=[emergency_category],
                concerns=["recent darkening", "bleeding"],
            ),
        )
        assert result.risk_level == RiskLevel.URGENT

    non_emergency = ["recent darkening", "bleeding", "bruise pain", "itching", "growing spot"]
    neutral = assess(
        None,
        _summary(red_flags=non_emergency, concerns=non_emergency),
    )
    assert neutral.risk_level == RiskLevel.LOW

    with_symptoms = assess(
        None,
        _summary(
            recent_change=True,
            bleeding_or_ulceration=True,
            red_flags=non_emergency,
            concerns=non_emergency,
        ),
    )
    assert with_symptoms.risk_level == RiskLevel.HIGH


def test_assess_accepts_optional_concerns_and_ignores_them_for_scoring() -> None:
    summary_with_concerns = _summary(
        recent_change=True,
        bleeding_or_ulceration=True,
        concerns=["recent darkening", "bleeding", "bruise pain"],
    )
    payload = summary_with_concerns.model_dump()

    result = assess(None, summary_with_concerns)
    assert result.risk_level == RiskLevel.HIGH
    assert result.risk_level != RiskLevel.URGENT

    response = client.post("/assess", json={"symptom_summary": payload})
    assert response.status_code == 200
    body = response.json()
    assert body["risk_level"] == "high"

    without_concerns = {key: value for key, value in payload.items() if key != "concerns"}
    response_without = client.post("/assess", json={"symptom_summary": without_concerns})
    assert response_without.status_code == 200
    assert response_without.json() == body

    symptoms_only_concerns = client.post(
        "/assess",
        json={
            "symptom_summary": {
                **without_concerns,
                "recent_change": False,
                "bleeding_or_ulceration": False,
                "concerns": ["recent darkening", "bleeding", "bruise pain"],
            }
        },
    )
    assert symptoms_only_concerns.status_code == 200
    assert symptoms_only_concerns.json()["risk_level"] == "low"
