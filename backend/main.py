"""FastAPI application entry point."""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from routes import assess, chat, image_screen
from settings import get_settings

settings = get_settings()

app = FastAPI(
    title="Health Screening Assistant API",
    description="Academic screening aid API. It does not provide medical diagnoses.",
    version="0.1.0",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(chat.router)
app.include_router(image_screen.router)
app.include_router(assess.router)


@app.get("/health", tags=["health"])
async def health_check() -> dict[str, str]:
    """Return service availability for local checks and deployment probes."""
    return {"status": "ok"}
