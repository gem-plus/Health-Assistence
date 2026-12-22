# Changelog (app repo)

Fusion logic, risk thresholds, and risk-related copy changes. Newest on top.
Model/eval history lives in the lesion-model-service repo.

## [Unreleased]

### 2026-12-22

- Hardened the emergency guard in `POST /chat` (risk-communication copy and safety-net behavior):
  - Normalized user text (lowercase, accent stripping, punctuation to spaces, collapsed whitespace) and matched `EMERGENCY_PHRASES` against both normalized and space-removed text to catch variants such as `"chestpain"`, `"chest  pain"`, and `"CHEST-PAIN!!"`.
  - Expanded `EMERGENCY_PHRASES` with common urgent variants (`"crushing chest"`, `"heart attack"`, `"cant breathe"`, `"shortness of breath"`, `"coughing blood"`, alongside existing variants).
  - Checked all user messages in the conversation on every turn (not only the latest message) and returned all matched category names in `symptom_summary.red_flags` with `needs_more_info=False`, skipping the LLM.
  - Replaced the fixed emergency reply with `EMERGENCY_REPLY_TEMPLATE` instructing the user to contact emergency services (configurable via `EMERGENCY_NUMBER_TEXT`, defaulting to `"your local emergency number"`) or go to the nearest emergency department immediately and not to wait for this tool.
  - Replaced the LLM reply text with the same fixed emergency reply when the LLM's `symptom_summary.red_flags` includes an emergency category, while preserving `symptom_summary`.
  - Reason: reduce missed emergency triggers from formatting/punctuation variants or earlier conversation turns, and prevent a generic non-urgent reply from masking an emergency red flag.

### 2026-12-13 (v1-tuned-val)

- Updated `THRESHOLDS_VERSION` from `"v1-placeholder"` to `"v1-tuned-val"` based on the 1,502-image validation set of the baseline ResNet18:
  - `MEL_FLAG`: `0.15` -> `0.15` — retained to favor sensitivity for melanoma screening at the moderate-risk review tier.
  - `MEL_STRONG`: `0.40` -> `0.40` — retained to escalate higher-confidence melanoma pattern scores to the high-risk tier.
  - `BCC_FLAG`: `0.25` -> `0.15` — lowered to catch more basal cell carcinoma cases for moderate-risk review without requiring top-class prediction.
  - `BCC_STRONG`: `0.50` -> `0.50` — retained to reserve high-risk escalation for stronger basal cell carcinoma pattern scores.
  - `AKIEC_FLAG`: `0.30` -> `0.15` — lowered to surface potential actinic keratosis / intraepithelial carcinoma patterns earlier at the moderate-risk tier.

### 2026-12-13

- Implemented deterministic rule-based `POST /assess` fusion engine (`v1-placeholder`) combining image classification probabilities and structured symptom summaries without LLM or network calls.
- Added placeholder risk thresholds (`MEL_FLAG=0.15`, `MEL_STRONG=0.40`, `BCC_FLAG=0.25`, `BCC_STRONG=0.50`, `AKIEC_FLAG=0.30`, `UNCERTAIN_TOP_PROB=0.50`) pending validation-set tuning, plus non-diagnostic recommendation templates, pattern-score reason templates, and screening disclaimer in `backend/risk/config.py`.

### 2026-12-01

- Added v1 symptom-intake prompt and emergency-response wording for the chat screening aid. The prompt and fixed emergency reply reinforce that the service is not a diagnosis or complete triage system.
- Added a 5-second retry for the primary LLM model, followed by one fallback-model attempt; failures remain generic to clients and include server-side diagnostics.
