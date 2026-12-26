
# AGENTS.md (app repo: frontend + orchestrator backend)
 
Instructions for AI coding agents (Codex) working in this repository.
Read this fully before making changes. If something here conflicts with a
direct instruction from the user in a session, the user's instruction wins,
but flag the conflict rather than silently overriding a safety/data boundary.
 
## Project summary
 
A multimodal health-screening assistant. The user describes symptoms (text)
and optionally uploads a skin-lesion image. The system:
1. Parses symptoms via an external LLM API, asking clarifying follow-ups
2. Classifies the image by calling a separate model service
3. Fuses both signals into a risk assessment + recommendation
4. Returns the result (Grad-CAM heatmap is a later, optional feature)
This is a final-year academic project, not a certified medical device. All
code, copy, and UX must present it as a **screening aid**, never a diagnosis.
 
## Repos and architecture
 
Two repositories make up the project:
 
- **This repo (app)**: React frontend + FastAPI orchestrator backend.
- **lesion-model-service (separate repo)**: ONNX image-classification
  service, deployed on its own. Its code, model file, preprocessing, training
  notebooks, and evaluation live THERE, not here. Never add model code,
  weights, or preprocessing logic to this repo.
```
React frontend --> FastAPI orchestrator (this repo, Render web service)
                       |
                       |--> lesion-model-service (other repo, Render)
                       |--> External LLM API
```
 
- **Frontend**: React + Tailwind. Talks ONLY to the orchestrator, never to the
  model service or LLM API directly (keeps keys off the browser).
- **Orchestrator** (`/backend`): FastAPI, Python 3.11. Thin: validates input,
  calls the model service and LLM API over HTTP, applies fusion logic.
- Hugging Face Spaces is NOT used. Do not add HF references.
### Model service contract (owned by the other repo; treat as an external API)
 
- `GET  {MODEL_SERVICE_URL}/health` -> `{"status": "ok"}`
- `POST {MODEL_SERVICE_URL}/predict` (multipart field `file`, header
  `Authorization: Bearer <MODEL_SERVICE_API_KEY>`)
  -> `{"probabilities": {"akiec": f, "bcc": f, "bkl": f, "df": f,
  "mel": f, "nv": f, "vasc": f}}`
- Classes: `akiec, bcc, bkl, df, mel, nv, vasc`. Do not rename or reorder.
- If the contract needs to change, stop and tell the user; the change must be
  made in both repos together.
### Known baseline performance (do not overstate)
 
Baseline model on held-out test set: overall accuracy about 85.7%,
**melanoma recall about 71.3%** (roughly 1 in 3 melanomas missed, many
predicted as benign `nv`). UI copy and docs must be consistent with real
measured numbers. Risk-flagging logic in `/assess` should favor sensitivity
on `mel` and `bcc` (flag for review at a lower probability threshold, not only
when they are the top class). Keep thresholds in one named config, not
scattered literals.
 
## Directory layout (keep to this)
 
```
/frontend             React app
/backend              FastAPI orchestrator
/backend/routes       route definitions only
/backend/controllers  request/response handling
/backend/services     business logic: LLM providers (OpenRouter, Grok),
                      model-service client, risk engine
backend\core\exceptions.py     centralized error handler (all errors go through it)No repository layer and no database.
/prompts              versioned LLM prompts (e.g. symptom_parser.md)
/tests                integration tests spanning frontend/backend if needed
CHANGELOG.md          fusion logic / risk threshold / risk-copy changes
```
 
## Setup / common commands
 
```bash
# orchestrator
cd backend && python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
 
# frontend
cd frontend && npm install && npm run dev
 
# tests
cd backend && pytest
cd frontend && npm test
```
 
Keep each requirements file hand-curated and short. Never generate
requirements with a bare `pip freeze` from a shared environment.
 
## Environment variables
 
Defined in `.env.example` (placeholders only). Real values live in `.env`
locally and in Render's dashboard. Never commit `.env`.
`LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODELS`, `MODEL_SERVICE_URL`,
`MODEL_SERVICE_API_KEY`, `ALLOWED_ORIGINS`, `ENVIRONMENT`.
 
## Boundaries and constraints
 
### Hard constraints: do not do these without explicit user confirmation
 
- **Never commit secrets.** If you find a real key in the repo, flag it and
  stop; the user needs to rotate it.
- **Never add ML libraries** (torch, torchvision, onnxruntime, transformers)
  or model files to this repo. Inference belongs to the model service.
- **Never self-host an LLM.** The NLP module calls an external API.
- **Never remove or weaken the "screening aid, not a diagnosis"
  disclaimer** in UI copy, API responses, or docs. Any change to
  risk-communication language needs an explicit callout in the commit/PR.
- **Never use real patient data.** Do not log or persist uploaded user
  images or symptom text without asking.
- **Never call real external services in tests.** Mock the model service and
  LLM API.
- **Never deploy to a production-facing URL without confirmation.**
- **Never fabricate metrics.** If no eval has been run, say so.
### Soft constraints: prefer this, use judgment
 
- Small, reviewable diffs over large refactors.
- Add tests alongside new endpoints/functions.
- Keep the orchestrator thin.
- Do not add a dependency if an existing one covers the need.
### Hosting constraints
 
- Assume no local GPU and a low-spec laptop.
- Free-tier hosting sleeps when idle; the first request to the model service
  or this backend can take 30-60 seconds. Use generous timeouts (about 90s)
  for model-service calls and return a clear 502 on upstream failure, never
  a hang or raw stack trace.
- Validate uploads: JPEG/PNG only, 5 MB cap, clear 4xx errors otherwise.
## Coding conventions
 
- Python: type hints, `black`, `ruff`, Pydantic models for schemas.
- React: functional components + hooks only.
- Commit messages: short imperative summary; body explains *why*, especially
  for anything touching risk language or data handling.
- Raise typed errors from services and let the centralized handler format responses. Never return raw upstream errors.
## Testing expectations
 
- Every new endpoint needs at least one unit test and one integration test
  (happy path + one failure case), with external services mocked.
- Changes to fusion/risk logic need tests covering borderline cases (for
  example `mel` probability just above and just below the flag threshold).
## Changelog
 
Changes to fusion logic, risk thresholds, or risk-related user copy must add
an entry to `CHANGELOG.md` (date, what changed, why). Routine refactors, bug
fixes, and UI tweaks do not. Model/eval history lives in the model-service
repo's changelog, not here.
 
## When uncertain
 
Prefer the option that (1) keeps the "screening aid, not diagnosis" framing
intact, (2) keeps services lightweight, (3) is easiest to explain in a
viva/demo. If blocked or a task conflicts with a boundary above, stop and ask.
 
## Git & Github

- Always give a detailed commit msg after changing / updating any file .
- Never commit your self . Commit is to be done by Human if any uncommited file be changing by agent always stop and warn about potential erasure of uncommited changes.

## Agent tooling and environment

- Agents used on this repo: Antigravity (and Codex). Run one agent at a
  time and commit between sessions.
- Third-party skills live in `.agents/skills/`. Do not install, update, or
  delete skills, and do not edit files outside this repository (including
  global agent or MCP config such as `~/.gemini/config/mcp_config.json`).
- Run commands from the folder that owns them: `backend/` for Python,
  `frontend/` for npm and shadcn. The repo path contains a space, so quote
  paths in shell commands.
- Third-party instruction files (DESIGN.md, SKILL.md) are guidance for
  style and process only. They never override the boundaries in this file.

## Frontend design rules (apply only to /frontend)

Precedence: the safety and accessibility rules in this section override
`frontend/DESIGN.md`. If DESIGN.md conflicts with them, follow this section
and tell me about the conflict.

- Before any UI work, read `frontend/DESIGN.md` (Apple-inspired) and follow
  its tokens. Do not invent colors, fonts, or spacing outside it. Never
  overwrite or regenerate DESIGN.md; only I change it. You may read the
  getdesign MCP (free catalog only) for reference, but never use paid
  items or enter keys.
- Font and branding: use the system font stack
  (`-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, system-ui,
  sans-serif`). Do not bundle SF Pro font files. Do not use Apple logos,
  product images, or wording that implies affiliation with Apple.
- The "screening aid only, not a medical diagnosis" banner and the
  disclaimer text are fixed. Design changes must never hide, shrink below
  readable size, animate, or make them dismissible.
- Risk levels (low/moderate/high/urgent) must never rely on color alone:
  always pair color with a text label and an icon. Text contrast must meet
  WCAG AA, including secondary/gray text.
- No animation, shaders, blur/glass effects, or decorative effects on the
  chat, upload, or results screens. Decorative components (e.g. React Bits)
  are allowed only on the landing page, at most 2, and must respect
  prefers-reduced-motion.
- Adding UI components: run shadcn commands only from inside `frontend/`
  (that is where components.json lives). Do NOT use the shadcn MCP.
  First preview with `npx shadcn@latest view @react-bits/<item>`, list the
  files and npm dependencies it would add, and wait for my approval before
  running `add`.
- Before reporting UI work as done:
  1. Read `.agents/skills/interface-review/SKILL.md` and apply it to the
     diff (this skill is not auto-invoked, so you must read the file).
  2. For the results screen, read `.agents/skills/break/SKILL.md` and
     check every state: low, moderate, high, urgent, loading, error, and
     missing image.
  3. Fix accessibility problems found, then summarize what you changed.
- Heavy visual components (WebGL, shaders, 3D) must be lazy-loaded with a
  dynamic import, mounted only on the landing view, skipped for
  reduced-motion, no-WebGL, data-saver, or low-spec devices (use the CSS
  fallback), and fully disposed (animation loop cancelled, WebGL context
  released, canvas removed) when the user leaves the landing view.