"""Provider registry and adapter factory."""

from typing import Callable

import httpx

from services.llm.base import LLMProvider, create_http_client
from services.llm.contracts import ErrorCategory, ProviderConfig, ProviderError
from services.llm.providers import GroqAdapter, OpenRouterAdapter

PROVIDER_ADAPTERS: dict[str, type[LLMProvider]] = {
    "openrouter": OpenRouterAdapter,
    "groq": GroqAdapter,
}


def register_provider(name: str, adapter: type[LLMProvider]) -> None:
    """Register a new provider adapter without modifying application logic."""
    PROVIDER_ADAPTERS[name.strip().casefold()] = adapter


def build_provider(
    config: ProviderConfig,
    client_factory: Callable[[httpx.Timeout], httpx.AsyncClient] = create_http_client,
) -> LLMProvider:
    """Instantiate the adapter registered for a provider name."""
    adapter = PROVIDER_ADAPTERS.get(config.name.strip().casefold())
    if adapter is None:
        raise ProviderError(ErrorCategory.CONFIGURATION)
    return adapter(config, client_factory=client_factory)
