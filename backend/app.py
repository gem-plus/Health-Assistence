"""FastAPI application entry point."""
from dotenv import load_dotenv

from fastapi import FastAPI

from routes import assess, chat, image_screen

load_dotenv(override=True)

app = FastAPI(
    title="Health Screening Assistant API",
    description="Academic screening aid API. It does not provide medical diagnoses.",
    version="0.1.0",
)

app.include_router(chat.router)
app.include_router(image_screen.router)
app.include_router(assess.router)


@app.get("/health", tags=["health"])
async def health_check() -> dict[str, str]:
    """Return service availability for local checks and deployment probes."""
    return {"status": "ok"}
