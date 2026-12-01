# Changelog (app repo)

Fusion logic, risk thresholds, and risk-related copy changes. Newest on top.
Model/eval history lives in the lesion-model-service repo.

## [Unreleased]

### 2026-12-01

- Added v1 symptom-intake prompt and emergency-response wording for the chat screening aid. The prompt and fixed emergency reply reinforce that the service is not a diagnosis or complete triage system.
- Added a 5-second retry for the primary LLM model, followed by one fallback-model attempt; failures remain generic to clients and include server-side diagnostics.
