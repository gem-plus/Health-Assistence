"""Application settings loaded from environment variables."""

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration for the orchestrator service."""

    model_config = SettingsConfigDict(
        env_file=Path(__file__).resolve().parents[1] / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    llm_api_key: str | None = None
    model_service_url: str | None = None
    model_service_api_key: str | None = None
    allowed_origins: str = "http://localhost:5173"
    environment: str = "development"

    @property
    def cors_origins(self) -> list[str]:
        """Return a trimmed list of origins configured in ALLOWED_ORIGINS."""
        return [origin.strip() for origin in self.allowed_origins.split(",") if origin.strip()]


def get_settings() -> Settings:
    """Load the current settings without exposing secret values."""
    return Settings()
