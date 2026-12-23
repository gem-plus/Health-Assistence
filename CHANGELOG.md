# Changelog (app repo)

Fusion logic, risk thresholds, and risk-related copy changes. Newest on top.
Model/eval history lives in the lesion-model-service repo.

## [Unreleased]

### 2026-12-23 (prompt v4, strict structured outputs)

- **Risk-communication callout (per `AGENTS.md`):** bumped `prompts/symptom_parser.md` to `v4` only to align the required JSON response shape with the strict schema. The "screening aid, not a doctor" framing, emergency category list, neutral completion wording, and fixed emergency reply are unchanged. The model is now explicitly instructed to always return `emergency: false` and `emergency_categories: []`; emergency determination remains server-side from user text and sanitized `red_flags`.
- Replaced `response_format: {"type": "json_object"}` with OpenRouter strict JSON Schema (`type: json_schema`, `strict: true`, `additionalProperties: false`, all properties required) derived directly from `SymptomChatResponse` / `SymptomSummary` via `model_json_schema()`, plus `provider: {"require_parameters": true}` so incompatible endpoints fail loudly instead of ignoring the schema.
- Hardened validation: strict/extra-forbid Pydantic models, recursive schema-shape validation (required keys, unknown keys, empty keys, types, enums), and refusal/incomplete-response checks. Added a prompt rule that greetings never erase earlier symptom context.
- Reason: enforce the existing response contract on every response (including greetings and follow-ups) without weakening validation or silently downgrading the response format.

### 2026-12-23 (chat UI, incomplete summary honesty)

- **Risk-communication change (explicit callout per `AGENTS.md`):** the chat "What I noted" card now always shows symptoms, location, duration, recent change, and bleeding/itching/pain, displaying "Not provided" for any value that is null or listed in `symptom_summary.missing_fields`. When `missing_fields` is non-empty, a neutral note with an info icon reads "Some details are missing, so the result may be less reliable." above the action buttons. The "screening aid only, not a medical diagnosis" banner and emergency alert styling are unchanged.
- Reason: avoid implying that an incomplete summary is complete, while keeping the reliability caveat neutral rather than alarmist or emergency-styled.

### 2026-12-23 (prompt v3, follow-up cap and summary completeness)

- **Risk-communication change (explicit callout per `AGENTS.md`):** bumped `prompts/symptom_parser.md` to `v3` and replaced completion wording so `/chat` never claims "enough" when required information is missing. The "screening aid only, not a medical diagnosis" disclaimer and fixed emergency reply are unchanged.
  - Added `missing_fields: [str]` to `SymptomSummary`, computed server-side from the final summary (`body_location`, `duration`, `recent_change`, and `bleeding_or_ulceration / itching_or_pain` when neither is answered). The model's own `missing_fields` value is ignored.
  - Before the follow-up cap, a finished summary with `missing_fields` is not accepted; the server calls the LLM again with a system note listing the missing fields and requesting ONE combined question. A summary with missing fields is accepted only at the follow-up cap.
  - When finishing with missing fields, the reply uses the server template `"Thanks. I could not collect everything ({fields}), so the result may be less reliable. Next you can add a photo of the spot, or skip this step."` With all required fields present, the neutral completion reply is `"Thanks, I have recorded your symptom details. Next you can add a photo of the spot, or skip this step."` Neither contains "enough".
  - Prompt v3 requires a different short invitation each time for non-symptom messages (with 2-3 concrete examples, never repeating a prior sentence), asks ONE combined question to disambiguate a vague location such as "chest", and forbids finishing while required fields are missing unless the follow-up limit note is present.
- Fixed follow-up counting: greetings, acknowledgements, test messages, and non-letter/short messages in `TRIVIAL_MESSAGES` do not consume `MAX_FOLLOWUP_QUESTIONS`. `followups_asked` counts only assistant messages after the first non-trivial user message; greeting-only conversations never trigger a summary.
- Added `MAX_USER_MESSAGES` (default `12`, documented in `backend/.env.example`): exceeding it stops LLM calls and returns the fixed reply `"I still need a description of a symptom. Please start over and describe what you are noticing, for example a skin spot, a rash, or pain."` with `needs_more_info=false`, `symptom_summary=null`, and `emergency=false`. The deterministic emergency guard still runs first on every message, including trivial ones.
- Reason: stop greetings from burning the follow-up budget, avoid premature "enough" claims that hide incomplete intake, and bound total user turns on free-tier hosting.

### 2026-12-23

- **Risk-communication change (explicit callout per `AGENTS.md`):** separated emergency red flags from neutral concerns in `POST /chat` and bumped `prompts/symptom_parser.md` to `v2`. The "screening aid only, not a medical diagnosis" disclaimer and fixed emergency reply are unchanged.
  - `red_flags` is now sanitized server-side to contain only canonical emergency categories (`chest pain`, `trouble breathing`, `severe bleeding`, `loss of consciousness`, `thoughts of self-harm`); all other LLM values are dropped.
  - Added `concerns: [str]` (default `[]`) to `SymptomSummary` for ordinary noteworthy findings such as `"recent darkening"`, `"bleeding"`, and `"bruise pain"`. `/assess` accepts `concerns` but ignores it for scoring, so concerns can never make `/assess` return `urgent`; urgent still requires an emergency category in `red_flags`.
  - Added `emergency: bool` and `emergency_categories: [str]` to the `/chat` response. `emergency` is true only when the deterministic emergency guard matches or the sanitized LLM `red_flags` contain an emergency category; in those cases the reply is replaced with the fixed emergency text. Nothing else may set `emergency`.
  - Prompt v2 restricts `red_flags` to emergency categories, requires location/duration/recent change/bleeding-ulceration-itching-pain before summarizing, combines related missing items into one question, treats greetings as no symptom information, stops asking once required fields are covered, and requires a neutral final reply (never urgent wording unless emergency is true).
- Enforced the follow-up cap on the server with `MAX_FOLLOWUP_QUESTIONS` (default `4`, also documented in `backend/.env.example`). Submitted assistant messages are counted; at the cap with a user reply, the upstream request includes an extra system note requiring `needs_more_info=false` and a summary. A stubborn LLM is retried once, and persistent failure returns a neutral `FALLBACK_SUMMARY_REPLY` with an empty/null `SymptomSummary`. The retry path is bounded and cannot loop forever.
- Reason: reserve urgent framing for true emergencies, stop ordinary skin findings from being treated as red flags, and prevent open-ended follow-up loops on free-tier hosting.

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
