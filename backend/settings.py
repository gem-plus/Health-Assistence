"""Application settings loaded from a .env file or process environment."""

from pathlib import Path

from dotenv import load_dotenv
from pydantic_settings import BaseSettings, SettingsConfigDict

from services.llm.contracts import ProviderConfig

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

    # Ordered, provider-agnostic LLM chain (environment-driven).
    primary_llm_provider: str = ""
    primary_llm_model: str = ""
    fallback_llm_provider: str = ""  # alias for FALLBACK_1_LLM_PROVIDER
    fallback_llm_model: str = ""  # alias for FALLBACK_1_LLM_MODEL
    fallback_1_llm_provider: str = ""
    fallback_1_llm_model: str = ""
    fallback_2_llm_provider: str = ""
    fallback_2_llm_model: str = ""

    # Provider-specific credentials, endpoints, and timeouts.
    openrouter_api_key: str | None = None
    openrouter_base_url: str = "https://openrouter.ai/api/v1"
    openrouter_timeout_seconds: float | None = None
    groq_api_key: str | None = None
    groq_base_url: str = "https://api.groq.com/openai/v1"
    groq_timeout_seconds: float | None = None

    llm_timeout_seconds: float = 30.0
    llm_max_attempts: int = 2
    llm_fallback_max_attempts: int = 1
    llm_total_deadline_seconds: float = 75.0
    llm_backoff_base_seconds: float = 5.0
    llm_backoff_jitter_seconds: float = 0.0
    llm_fallback_enabled: bool = True
    llm_max_tokens: int = 2048

    # Deprecated single-provider environment variables. Kept only so existing
    # local .env files keep working; new deployments use the provider chain.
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
        return [
            origin.strip().rstrip("/")
            for origin in self.allowed_origins.split(",")
            if origin.strip()
        ]

    @property
    def llm_model_list(self) -> list[str]:
        """Return LLM model IDs in the configured failover order."""
        return [model.strip() for model in self.llm_models.split(",") if model.strip()]

    @property
    def llm_provider_chain(self) -> tuple[tuple[str, str], ...]:
        """Return ordered (provider, model) entries from the provider chain config."""
        if self.primary_llm_provider and self.primary_llm_model:
            entries: list[tuple[str, str]] = [
                (self.primary_llm_provider.strip().casefold(), self.primary_llm_model.strip())
            ]
            fallbacks = [
                (self.fallback_1_llm_provider or self.fallback_llm_provider,
                 self.fallback_1_llm_model or self.fallback_llm_model),
                (self.fallback_2_llm_provider, self.fallback_2_llm_model),
            ]
            for provider, model in fallbacks:
                if provider and model:
                    entries.append((provider.strip().casefold(), model.strip()))
            return tuple(entries)

        # Backwards-compatible transition mapping for legacy LLM_* variables.
        if self.llm_api_key and self.llm_model_list:
            return tuple(("openrouter", model) for model in self.llm_model_list[:3])
        return ()

    def _provider_auth(self, name: str) -> tuple[str | None, str, float]:
        """Return (api_key, base_url, timeout) for a configured provider name."""
        if name == "openrouter":
            legacy_chain = not (self.primary_llm_provider and self.primary_llm_model)
            key = self.openrouter_api_key or (self.llm_api_key if legacy_chain else None)
            default_url = "https://openrouter.ai/api/v1"
            url = (
                self.openrouter_base_url
                if self.openrouter_api_key or self.openrouter_base_url != default_url
                else (self.llm_base_url if legacy_chain else default_url)
            )
            return key, url, self.openrouter_timeout_seconds or self.llm_timeout_seconds
        if name == "groq":
            return (
                self.groq_api_key,
                self.groq_base_url,
                self.groq_timeout_seconds or self.llm_timeout_seconds,
            )
        return None, "", self.llm_timeout_seconds

    @property
    def llm_provider_configs(self) -> tuple[ProviderConfig, ...]:
        """Return immutable, environment-derived configuration for every chain entry."""
        configs: list[ProviderConfig] = []
        for name, model in self.llm_provider_chain:
            api_key, base_url, timeout = self._provider_auth(name)
            configs.append(
                ProviderConfig(
                    name=name,
                    api_key=api_key,
                    base_url=base_url,
                    model=model,
                    timeout_seconds=timeout,
                )
            )
        return tuple(configs)


def get_settings() -> Settings:
    """Load the current settings without exposing secret values."""
    return Settings()
