# Changelog (app repo)

Fusion logic, risk thresholds, and risk-related copy changes. Newest on top.
Model/eval history lives in the lesion-model-service repo.

## [Unreleased]

### 2026-12-13

- Implemented deterministic rule-based `POST /assess` fusion engine (`v1-placeholder`) combining image classification probabilities and structured symptom summaries without LLM or network calls.
- Added placeholder risk thresholds (`MEL_FLAG=0.15`, `MEL_STRONG=0.40`, `BCC_FLAG=0.25`, `BCC_STRONG=0.50`, `AKIEC_FLAG=0.30`, `UNCERTAIN_TOP_PROB=0.50`) pending validation-set tuning, plus non-diagnostic recommendation templates, pattern-score reason templates, and screening disclaimer in `backend/risk/config.py`.

### 2026-12-01

- Added v1 symptom-intake prompt and emergency-response wording for the chat screening aid. The prompt and fixed emergency reply reinforce that the service is not a diagnosis or complete triage system.
- Added a 5-second retry for the primary LLM model, followed by one fallback-model attempt; failures remain generic to clients and include server-side diagnostics.
