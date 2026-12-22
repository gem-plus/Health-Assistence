"""Application settings loaded from a .env file or process environment."""

from pathlib import Path

from dotenv import load_dotenv
from pydantic_settings import BaseSettings, SettingsConfigDict

ENV_FILE = Path(__file__).resolve().parent / ".env"

# Load local development values once. Existing process variables (for example,
# Render environment variables) take precedence and are not overwritten.
load_dotenv(dotenv_path=ENV_FILE, override=False)


class Settings(BaseSettings):
    """Runtime configuration for the orchestrator service."""

    model_config = SettingsConfigDict(
        env_file=ENV_FILE,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    llm_api_key: str | None = None
    llm_base_url: str = "https://openrouter.ai/api/v1"
    llm_models: str = ""
    model_service_url: str | None = None
    model_service_api_key: str | None = None
    allowed_origins: str = "http://localhost:5173"
    environment: str = "development"
    emergency_number_text: str = "your local emergency number"
    max_followup_questions: int = 4
    max_user_messages: int = 12

    @property
    def cors_origins(self) -> list[str]:
        """Return a trimmed list of origins configured in ALLOWED_ORIGINS."""
        return [origin.strip() for origin in self.allowed_origins.split(",") if origin.strip()]

    @property
    def llm_model_list(self) -> list[str]:
        """Return LLM model IDs in the configured failover order."""
        return [model.strip() for model in self.llm_models.split(",") if model.strip()]


def get_settings() -> Settings:
    """Load the current settings without exposing secret values."""
    return Settings()
