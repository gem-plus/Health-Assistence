# Health Screening Assistant — Frontend

React + Tailwind + Vite frontend for the multimodal health-screening assistant prototype (screening aid only, not a medical diagnosis).

## Setup & Running Locally

1. Copy the environment template and set the orchestrator URL if needed:

   ```bash
   cd frontend
   cp .env.example .env
   ```

   `VITE_API_BASE_URL` defaults to `http://localhost:8000`.

2. Install dependencies and start the Vite dev server:

   ```bash
   cd frontend
   npm install
   npm run dev
   ```

## Running Tests

Frontend tests use Vitest and React Testing Library with `fetch` mocked (no external backend calls):

```bash
cd frontend
npm test
```
