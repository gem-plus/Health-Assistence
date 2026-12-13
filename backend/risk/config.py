"""Thresholds, class definitions, and copy constants for risk assessment."""

# Chosen on the validation set (1,502 images) of the baseline ResNet18; see CHANGELOG.
THRESHOLDS_VERSION = "v1-tuned-val"

MODEL_CLASSES: tuple[str, ...] = ("akiec", "bcc", "bkl", "df", "mel", "nv", "vasc")
PROB_SUM_MIN = 0.98
PROB_SUM_MAX = 1.02

MEL_FLAG = 0.15
MEL_STRONG = 0.40
BCC_FLAG = 0.15
BCC_STRONG = 0.50
AKIEC_FLAG = 0.15
UNCERTAIN_TOP_PROB = 0.50

CLASS_DISPLAY_NAMES: dict[str, str] = {
    "mel": "melanoma",
    "bcc": "basal cell carcinoma",
    "akiec": "actinic keratosis or intraepithelial carcinoma",
}

RECOMMENDATIONS: dict[str, str] = {
    "urgent": "Contact emergency services or a doctor right away.",
    "high": "Arrange to see a doctor or dermatologist as soon as possible.",
    "moderate": "Book an appointment with a doctor or dermatologist soon.",
    "low": (
        "No strong warning signs were detected by this tool, but that does NOT "
        "rule anything out; keep an eye on it and see a doctor if it changes, "
        "bleeds, itches, or grows."
    ),
}

DISCLAIMER = (
    "This tool is a screening aid, not a medical diagnosis. It cannot confirm "
    "or rule out any condition. Always consult a qualified healthcare professional."
)

STRONG_IMAGE_REASON_TEMPLATE = (
    "The image analysis gave a strongly elevated score ({score:.2f}) to a pattern "
    "associated with {label}."
)
FLAG_IMAGE_REASON_TEMPLATE = (
    "The image analysis gave a higher-than-usual score ({score:.2f}) to a pattern "
    "associated with {label}."
)
UNCERTAIN_IMAGE_REASON_TEMPLATE = (
    "The image analysis had low confidence (top pattern score {score:.2f}); "
    "a clearer, well-lit photo is recommended."
)

EMERGENCY_SYMPTOM_REASON_TEMPLATE = (
    "Reported symptoms include an urgent warning sign ({flags}) that requires "
    "immediate medical attention."
)
RECENT_CHANGE_AND_BLEEDING_REASON = (
    "Reported symptoms include both recent lesion changes and bleeding or ulceration."
)
RECENT_CHANGE_REASON = (
    "Reported symptoms include recent changes to the spot or lesion."
)
BLEEDING_REASON = "Reported symptoms include bleeding or ulceration."
SEVERE_SYMPTOM_REASON = "Reported symptom severity is severe."
CORROBORATION_REASON = (
    "Both an elevated image pattern score and concerning symptom changes "
    "(recent change or bleeding) were present, increasing the overall screening concern."
)
