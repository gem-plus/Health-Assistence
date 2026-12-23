"""Tests for provider adapters, capability checks, and the provider registry."""

import asyncio
from pathlib import Path
import sys

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from services.llm import (  # noqa: E402
    STRICT_RESPONSE_SCHEMA,
    SymptomChatResponse,
    strict_json_schema,
)
from services.llm.base import extract_chat_completion  # noqa: E402
from services.llm.capabilities import provider_supports_schema  # noqa: E402
from services.llm.contracts import (  # noqa: E402
    ErrorCategory,
    LLMRequest,
    ProviderCapabilities,
    ProviderConfig,
    ProviderError,
)
from services.llm.registry import PROVIDER_ADAPTERS, build_provider, register_provider  # noqa: E402
from services.llm.providers import GroqAdapter, OpenRouterAdapter  # noqa: E402

REQUEST = LLMRequest(
    messages=({"role": "user", "content": "I have a rash."},),
    response_schema=STRICT_RESPONSE_SCHEMA,
    response_model=SymptomChatResponse,
    schema_name="symptom_chat_response",
    request_id="req-123",
)


class DummyAdapter(OpenRouterAdapter):
    name = "dummy"


def test_registry_includes_openrouter_and_groq_and_allows_registration() -> None:
    assert build_provider(
        ProviderConfig("openrouter", "key", "https://or.example/v1", "m1")
    ).__class__ is OpenRouterAdapter
    assert build_provider(
        ProviderConfig("groq", "key", "https://groq.example/v1", "m2")
    ).__class__ is GroqAdapter

    register_provider("dummy", DummyAdapter)
    assert PROVIDER_ADAPTERS["dummy"] is DummyAdapter
    assert isinstance(
        build_provider(ProviderConfig("dummy", "key", "https://d.example/v1", "m3")),
        DummyAdapter,
    )
    PROVIDER_ADAPTERS.pop("dummy")

    with pytest.raises(ProviderError) as exc:
        build_provider(ProviderConfig("unknown", "key", "https://x.example/v1", "m"))
    assert exc.value.category == ErrorCategory.CONFIGURATION


def test_openrouter_adapter_auth_endpoint_and_strict_body() -> None:
    adapter = OpenRouterAdapter(
        ProviderConfig("openrouter", "or-secret", "https://or.example/v1/", "model-a")
    )
    assert adapter.endpoint == "https://or.example/v1/chat/completions"
    assert adapter.headers == {"Authorization": "Bearer or-secret"}
    assert adapter.capabilities.strict_json_schema
    body = adapter.build_body(REQUEST)
    assert body["model"] == "model-a"
    assert body["provider"] == {"require_parameters": True}
    assert body["response_format"] == {
        "type": "json_schema",
        "json_schema": {
            "name": "symptom_chat_response",
            "strict": True,
            "schema": strict_json_schema(SymptomChatResponse),
        },
    }
    assert body["messages"] == [{"role": "user", "content": "I have a rash."}]


def test_groq_adapter_auth_endpoint_and_identical_strict_schema() -> None:
    adapter = GroqAdapter(
        ProviderConfig("groq", "g-secret", "https://groq.example/openai/v1", "gpt-oss-120b")
    )
    assert adapter.endpoint == "https://groq.example/openai/v1/chat/completions"
    assert adapter.headers == {"Authorization": "Bearer g-secret"}
    body = adapter.build_body(REQUEST)
    assert body["model"] == "gpt-oss-120b"
    assert "provider" not in body
    assert body["response_format"] == OpenRouterAdapter(
        ProviderConfig("openrouter", "or-secret", "https://or.example/v1", "model-a")
    ).build_body(REQUEST)["response_format"]
    assert body["temperature"] == 0.2
    assert body["max_completion_tokens"] == 2048
    assert body["reasoning_effort"] == "low"


@pytest.mark.parametrize(
    ("adapter_cls", "base_url"),
    [
        (OpenRouterAdapter, "https://or.example/v1"),
        (GroqAdapter, "https://groq.example/v1"),
    ],
)
@pytest.mark.parametrize(
    ("status", "payload", "expected"),
    [
        (401, {"error": {"message": "bad key"}}, ErrorCategory.AUTH),
        (403, {"error": {"message": "forbidden"}}, ErrorCategory.AUTH),
        (429, {"error": {"message": "slow down"}}, ErrorCategory.RATE_LIMIT),
        (500, None, ErrorCategory.SERVER_ERROR),
        (502, None, ErrorCategory.SERVER_ERROR),
        (503, None, ErrorCategory.SERVER_ERROR),
        (504, None, ErrorCategory.SERVER_ERROR),
        (400, {"error": {"code": "invalid_json_schema"}}, ErrorCategory.UNSUPPORTED_SCHEMA),
        (404, {"error": {"code": "no_endpoints_found"}}, ErrorCategory.UNSUPPORTED_SCHEMA),
        (400, {"error": {"code": "invalid_request"}}, ErrorCategory.BAD_REQUEST),
    ],
)
def test_adapter_error_classification(
    adapter_cls: type[OpenRouterAdapter] | type[GroqAdapter],
    base_url: str,
    status: int,
    payload: object,
    expected: ErrorCategory,
) -> None:
    adapter = adapter_cls(ProviderConfig(adapter_cls.name, "key", base_url, "model"))
    assert adapter.classify_error(status, payload) == expected


@pytest.mark.parametrize(
    ("status", "expected"),
    [(401, ErrorCategory.AUTH), (429, ErrorCategory.RATE_LIMIT), (503, ErrorCategory.SERVER_ERROR)],
)
def test_adapter_complete_raises_classified_provider_error(
    status: int, expected: ErrorCategory
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"error": {"code": "some_code"}})

    client_factory = lambda timeout: httpx.AsyncClient(
        transport=httpx.MockTransport(handler), timeout=timeout
    )
    adapter = GroqAdapter(
        ProviderConfig("groq", "key", "https://groq.example/v1", "model"),
        client_factory=client_factory,
    )
    with pytest.raises(ProviderError) as exc:
        asyncio.run(adapter.complete(REQUEST, timeout=5))
    assert exc.value.category == expected
    assert exc.value.status_code == status


def test_adapter_complete_timeout_is_classified_as_timeout() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    client_factory = lambda timeout: httpx.AsyncClient(
        transport=httpx.MockTransport(handler), timeout=timeout
    )
    adapter = OpenRouterAdapter(
        ProviderConfig("openrouter", "key", "https://or.example/v1", "model"),
        client_factory=client_factory,
    )
    with pytest.raises(ProviderError) as exc:
        asyncio.run(adapter.complete(REQUEST, timeout=5))
    assert exc.value.category == ErrorCategory.TIMEOUT


def test_capability_system_rejects_missing_strict_features_without_downgrade() -> None:
    full = ProviderCapabilities(
        strict_json_schema=True,
        required_fields=True,
        nullable_fields=True,
        nested_objects=True,
        additional_properties_false=True,
    )
    assert provider_supports_schema(full, STRICT_RESPONSE_SCHEMA)

    missing = [
        ProviderCapabilities(strict_json_schema=False),
        ProviderCapabilities(
            strict_json_schema=True,
            required_fields=False,
            nullable_fields=True,
            nested_objects=True,
            additional_properties_false=True,
        ),
        ProviderCapabilities(
            strict_json_schema=True,
            required_fields=True,
            nullable_fields=False,
            nested_objects=True,
            additional_properties_false=True,
        ),
        ProviderCapabilities(
            strict_json_schema=True,
            required_fields=True,
            nullable_fields=True,
            nested_objects=False,
            additional_properties_false=True,
        ),
        ProviderCapabilities(
            strict_json_schema=True,
            required_fields=True,
            nullable_fields=True,
            nested_objects=True,
            additional_properties_false=False,
        ),
    ]
    for capabilities in missing:
        assert not provider_supports_schema(capabilities, STRICT_RESPONSE_SCHEMA)


@pytest.mark.parametrize(
    "choice",
    [
        {"finish_reason": "length", "message": {"content": "{}"}},
        {"finish_reason": "content_filter", "message": {"content": "{}"}},
        {"message": {"content": None, "refusal": "I cannot answer"}},
        {"message": {"content": "   "}},
        {"message": {}},
    ],
)
def test_extract_chat_completion_rejects_incomplete_responses(choice: dict) -> None:
    with pytest.raises(ProviderError) as exc:
        extract_chat_completion({"choices": [choice]})
    assert exc.value.category == ErrorCategory.INCOMPLETE_RESPONSE


def test_extract_chat_completion_returns_content_usage_and_model() -> None:
    content, usage, model = extract_chat_completion(
        {
            "model": "provider-model-id",
            "choices": [{"message": {"content": "{}"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
        }
    )
    assert content == "{}"
    assert usage == {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30}
    assert model == "provider-model-id"

