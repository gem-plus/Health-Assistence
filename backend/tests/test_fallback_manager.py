"""Tests for the centralized fallback manager and provider-agnostic LLM service."""

import asyncio
import json
import logging
from pathlib import Path
import sys
from typing import Callable

import httpx
from fastapi.testclient import TestClient
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import app  # noqa: E402
from services import llm_client  # noqa: E402
from services.llm import (  # noqa: E402
    STRICT_RESPONSE_SCHEMA,
    SymptomChatResponse,
    create_llm_service,
)
from services.llm import fallback_manager  # noqa: E402
from services.llm.contracts import LLMServiceError  # noqa: E402
from tests.test_chat import FOLLOW_UP, _configure_llm, _mock_sleep  # noqa: E402

client = TestClient(app)
GOOD_REPLY = json.dumps(FOLLOW_UP)
URLS = {
    "openrouter": "https://openrouter.example/api/v1",
    "groq": "https://groq.example/openai/v1",
}
KEYS = {"openrouter": "or-test-key", "groq": "groq-test-key"}
MODELS = {"openrouter": "nemotron-model", "groq": "gpt-oss-120b"}


def _completion(content: object, model: str = "m", **extra_choice: object) -> httpx.Response:
    choice: dict[str, object] = {"message": {"content": content}, **extra_choice}
    return httpx.Response(
        200,
        json={
            "model": model,
            "choices": [choice],
            "usage": {"prompt_tokens": 11, "completion_tokens": 7},
        },
    )


def _mock_sleep(monkeypatch) -> list[float]:
    delays: list[float] = []

    async def fake_sleep(delay: float) -> None:
        delays.append(delay)

    monkeypatch.setattr(fallback_manager.asyncio, "sleep", fake_sleep)
    return delays


def _configure_chain(
    monkeypatch,
    handlers: dict[str, Callable[[httpx.Request], httpx.Response]],
    *,
    primary: str = "openrouter",
    fallback: str = "groq",
    primary_model: str | None = None,
    fallback_model: str | None = None,
    **extra_env: str,
):
    """Configure provider chain purely through environment variables."""
    for key in (
        "FALLBACK_1_LLM_PROVIDER", "FALLBACK_1_LLM_MODEL",
        "FALLBACK_2_LLM_PROVIDER", "FALLBACK_2_LLM_MODEL",
        "FALLBACK_LLM_PROVIDER", "FALLBACK_LLM_MODEL",
        "OPENROUTER_TIMEOUT_SECONDS", "GROQ_TIMEOUT_SECONDS",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("PRIMARY_LLM_PROVIDER", primary)
    monkeypatch.setenv("PRIMARY_LLM_MODEL", primary_model or MODELS[primary])
    for name, base_url in URLS.items():
        monkeypatch.setenv(f"{name.upper()}_BASE_URL", base_url)
        monkeypatch.setenv(f"{name.upper()}_API_KEY", KEYS[name])
    if fallback:
        monkeypatch.setenv("FALLBACK_1_LLM_PROVIDER", fallback)
        monkeypatch.setenv("FALLBACK_1_LLM_MODEL", fallback_model or MODELS[fallback])
    monkeypatch.setenv("LLM_TIMEOUT_SECONDS", "30")
    monkeypatch.setenv("LLM_MAX_ATTEMPTS", "2")
    monkeypatch.setenv("LLM_FALLBACK_MAX_ATTEMPTS", "1")
    monkeypatch.setenv("LLM_TOTAL_DEADLINE_SECONDS", "75")
    monkeypatch.setenv("LLM_BACKOFF_BASE_SECONDS", "5")
    monkeypatch.setenv("LLM_BACKOFF_JITTER_SECONDS", "0")
    monkeypatch.setenv("LLM_FALLBACK_ENABLED", "true")
    for key, value in extra_env.items():
        monkeypatch.setenv(key, value)

    def client_factory(timeout: httpx.Timeout) -> httpx.AsyncClient:
        def dispatch(request: httpx.Request) -> httpx.Response:
            provider = next(
                name for name, url in URLS.items() if str(request.url).startswith(url)
            )
            return handlers[provider](request)

        return httpx.AsyncClient(transport=httpx.MockTransport(dispatch), timeout=timeout)

    return create_llm_service(client_factory=client_factory)


def _run_complete(service, messages: list[dict[str, str]] | None = None):
    messages = messages or [
        {"role": "system", "content": "v4 system prompt"},
        {"role": "user", "content": "I have a changing dark spot."},
    ]
    return asyncio.run(service.complete(messages, SymptomChatResponse, request_id="req-abc"))


def _assert_strict_schema(body: dict) -> None:
    response_format = body["response_format"]
    assert response_format["type"] == "json_schema"
    assert response_format["json_schema"]["name"] == "symptom_chat_response"
    assert response_format["json_schema"]["strict"] is True
    assert response_format["json_schema"]["schema"] == STRICT_RESPONSE_SCHEMA


def test_primary_succeeds_with_standardized_response_and_usage(monkeypatch, caplog) -> None:
    caplog.set_level(logging.INFO)
    seen: list[httpx.Request] = []

    def or_handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        _assert_strict_schema(json.loads(request.content))
        return _completion(GOOD_REPLY, model="reported-model")

    service = _configure_chain(monkeypatch, {"openrouter": or_handler})
    result = _run_complete(service)

    assert isinstance(result.data, SymptomChatResponse)
    assert result.provider == "openrouter"
    assert result.model == "reported-model"
    assert result.usage == {"prompt_tokens": 11, "completion_tokens": 7}
    assert result.duration_ms >= 0
    assert result.attempt == 1
    assert result.is_fallback is False
    assert result.validation_status == "passed"
    assert len(seen) == 1
    assert seen[0].headers["Authorization"] == f"Bearer {KEYS['openrouter']}"
    assert "llm_primary_selected" in caplog.text
    assert "llm_request_succeeded" in caplog.text
    assert "request_id=req-abc" in caplog.text
    assert "validation_status=passed" in caplog.text
    assert "usage_in=11" in caplog.text
    assert "usage_out=7" in caplog.text
    assert KEYS["openrouter"] not in caplog.text


@pytest.mark.parametrize(
    ("failure", "expected_category"),
    [
        (lambda: httpx.Response(429, json={"error": {"code": "rate_limit"}}), "rate_limit"),
        (lambda: (_ for _ in ()).throw(httpx.ReadTimeout("private details")), "timeout"),
        (lambda: httpx.Response(500, text="private details"), "server_error"),
        (lambda: _completion("not json"), "malformed_json"),
        (
            lambda: _completion(
                json.dumps({k: v for k, v in FOLLOW_UP.items() if k != "emergency"})
            ),
            "validation_error",
        ),
        (lambda: _completion(GOOD_REPLY, finish_reason="length"), "incomplete_response"),
        (lambda: _completion(None, refusal="I cannot answer"), "incomplete_response"),
    ],
)
def test_primary_failure_triggers_fallback_with_same_messages_and_strict_schema(
    monkeypatch, caplog, failure, expected_category
) -> None:
    caplog.set_level(logging.INFO)
    _mock_sleep(monkeypatch)
    primary_bodies: list[dict] = []
    fallback_bodies: list[dict] = []

    def or_handler(request: httpx.Request) -> httpx.Response:
        primary_bodies.append(json.loads(request.content))
        return failure()

    def groq_handler(request: httpx.Request) -> httpx.Response:
        fallback_bodies.append(json.loads(request.content))
        _assert_strict_schema(fallback_bodies[-1])
        assert "provider" not in fallback_bodies[-1]
        return _completion(GOOD_REPLY, model="gpt-oss-120b")

    service = _configure_chain(
        monkeypatch,
        {"openrouter": or_handler, "groq": groq_handler},
    )
    result = _run_complete(service)

    assert result.provider == "groq"
    assert result.is_fallback is True
    assert result.attempt == 3
    assert result.validation_status == "passed"
    assert len(primary_bodies) == 2
    assert len(fallback_bodies) == 1
    all_bodies = [*primary_bodies, *fallback_bodies]
    assert all(body["messages"] == all_bodies[0]["messages"] for body in all_bodies)
    assert all(body["response_format"] == all_bodies[0]["response_format"] for body in all_bodies)
    assert all(body["temperature"] == 0.2 for body in all_bodies)
    assert all(body["max_tokens"] == 2048 for body in primary_bodies)
    assert all(body["max_completion_tokens"] == 2048 for body in fallback_bodies)
    assert all(body["provider"] == {"require_parameters": True} for body in primary_bodies)
    assert f"failure_category={expected_category}" in caplog.text
    assert "llm_fallback_selected" in caplog.text
    assert "provider=groq" in caplog.text
    assert "private details" not in caplog.text


def test_conversation_history_is_preserved_exactly_across_fallback_and_no_duplicates(
    monkeypatch,
) -> None:
    _mock_sleep(monkeypatch)
    history = [
        {"role": "system", "content": "v4 system prompt"},
        {"role": "user", "content": "I have a changing dark spot on my left forearm."},
        {"role": "assistant", "content": "Has it bled or itched?"},
        {"role": "user", "content": "It bled twice."},
    ]
    bodies: list[dict] = []

    def or_handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(503)

    def groq_handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return _completion(GOOD_REPLY)

    service = _configure_chain(
        monkeypatch, {"openrouter": or_handler, "groq": groq_handler}
    )
    result = _run_complete(service, history)

    assert result.data == SymptomChatResponse.model_validate(FOLLOW_UP)
    assert len(bodies) == 3
    for body in bodies:
        assert body["messages"] == history
    assert [message["role"] for message in history].count("user") == 2


def test_both_providers_fail_bounded_attempts_and_no_downgrade(monkeypatch, caplog) -> None:
    caplog.set_level(logging.INFO)
    models: list[str] = []
    delays = _mock_sleep(monkeypatch)

    def or_handler(request: httpx.Request) -> httpx.Response:
        models.append(json.loads(request.content)["model"])
        return httpx.Response(503)

    def groq_handler(request: httpx.Request) -> httpx.Response:
        models.append(json.loads(request.content)["model"])
        return httpx.Response(503)

    service = _configure_chain(
        monkeypatch, {"openrouter": or_handler, "groq": groq_handler}
    )
    with pytest.raises(LLMServiceError):
        _run_complete(service)

    assert models == ["nemotron-model", "nemotron-model", "gpt-oss-120b"]
    assert delays == [5]
    assert "failure_category=server_error" in caplog.text
    assert "failure_category=all_providers_failed" in caplog.text
    assert "request_id=req-abc" in caplog.text


def test_both_providers_return_invalid_responses_never_bypass_validation(
    monkeypatch, caplog
) -> None:
    caplog.set_level(logging.INFO)
    _mock_sleep(monkeypatch)
    bodies: list[dict] = []

    def bad_handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        _assert_strict_schema(bodies[-1])
        return _completion(
            json.dumps({**FOLLOW_UP, "extra": "unexpected", "needs_more_info": "yes"})
        )

    service = _configure_chain(
        monkeypatch, {"openrouter": bad_handler, "groq": bad_handler}
    )
    with pytest.raises(LLMServiceError):
        _run_complete(service)

    assert len(bodies) == 3
    assert caplog.text.count("failure_category=validation_error") == 3


def test_authentication_failure_does_not_retry_primary_but_allows_independent_fallback(
    monkeypatch, caplog
) -> None:
    caplog.set_level(logging.INFO)
    or_calls = 0
    groq_calls = 0

    def or_handler(request: httpx.Request) -> httpx.Response:
        nonlocal or_calls
        or_calls += 1
        return httpx.Response(401, json={"error": {"code": "invalid_api_key"}})

    def groq_handler(request: httpx.Request) -> httpx.Response:
        nonlocal groq_calls
        groq_calls += 1
        return _completion(GOOD_REPLY)

    service = _configure_chain(
        monkeypatch, {"openrouter": or_handler, "groq": groq_handler}
    )
    result = _run_complete(service)

    assert result.provider == "groq"
    assert or_calls == 1
    assert groq_calls == 1
    assert "failure_category=auth" in caplog.text


def test_auth_failure_with_same_credentials_on_all_providers_does_not_fallback(
    monkeypatch,
) -> None:
    calls = 0

    def bad_auth(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(401, json={"error": {"code": "invalid_api_key"}})

    service = _configure_chain(
        monkeypatch,
        {"openrouter": bad_auth, "groq": bad_auth},
        GROQ_API_KEY=KEYS["openrouter"],
    )
    with pytest.raises(LLMServiceError):
        _run_complete(service)
    assert calls == 1


def test_missing_provider_credentials_are_configuration_error_without_fallback(
    monkeypatch, caplog
) -> None:
    caplog.set_level(logging.INFO)
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return _completion(GOOD_REPLY)

    service = _configure_chain(
        monkeypatch, {"openrouter": handler, "groq": handler}, OPENROUTER_API_KEY=""
    )
    with pytest.raises(LLMServiceError):
        _run_complete(service)
    assert calls == 0
    assert "failure_category=configuration" in caplog.text


def test_fallback_disabled_never_calls_fallback_provider(monkeypatch) -> None:
    groq_calls = 0

    def or_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503)

    def groq_handler(request: httpx.Request) -> httpx.Response:
        nonlocal groq_calls
        groq_calls += 1
        return _completion(GOOD_REPLY)

    service = _configure_chain(
        monkeypatch,
        {"openrouter": or_handler, "groq": groq_handler},
        LLM_FALLBACK_ENABLED="false",
    )
    with pytest.raises(LLMServiceError):
        _run_complete(service)
    assert groq_calls == 0


def test_switching_providers_by_environment_variables_only(monkeypatch) -> None:
    _mock_sleep(monkeypatch)
    seen: list[tuple[str, str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        _assert_strict_schema(body)
        seen.append((str(request.url), request.headers["Authorization"], body["model"]))
        return _completion(GOOD_REPLY)

    service = _configure_chain(
        monkeypatch,
        {"openrouter": handler, "groq": handler},
        primary="groq",
        primary_model="env-primary-groq-model",
        fallback="openrouter",
        fallback_model="env-fallback-or-model",
    )
    result = _run_complete(service)
    assert result.provider == "groq"
    assert seen == [
        (f"{URLS['groq']}/chat/completions", f"Bearer {KEYS['groq']}", "env-primary-groq-model")
    ]

    # Fail both primary attempts to prove the new fallback comes from env vars only.
    groq_calls = 0

    def groq_fallback_handler(request: httpx.Request) -> httpx.Response:
        nonlocal groq_calls
        groq_calls += 1
        seen.append(
            (
                str(request.url),
                request.headers["Authorization"],
                json.loads(request.content)["model"],
            )
        )
        if groq_calls <= 2:
            return httpx.Response(503)
        return _completion(GOOD_REPLY)

    service = _configure_chain(
        monkeypatch,
        {"groq": groq_fallback_handler, "openrouter": handler},
        primary="groq",
        primary_model="env-primary-groq-model",
        fallback="openrouter",
        fallback_model="env-fallback-or-model",
    )
    result = _run_complete(service)
    assert result.provider == "openrouter"
    assert seen[-1] == (
        f"{URLS['openrouter']}/chat/completions",
        f"Bearer {KEYS['openrouter']}",
        "env-fallback-or-model",
    )


def test_greeting_after_symptoms_preserves_context_and_full_json_shape(monkeypatch) -> None:
    _mock_sleep(monkeypatch)
    history = [
        {"role": "user", "content": "I have a changing dark spot on my left forearm."},
        {"role": "assistant", "content": "Has the spot bled, itched, or become painful?"},
        {"role": "user", "content": "hey"},
    ]
    bodies: list[dict] = []

    def or_handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(503)

    def groq_handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return _completion(GOOD_REPLY)

    service = _configure_chain(
        monkeypatch, {"openrouter": or_handler, "groq": groq_handler}
    )
    messages = [{"role": "system", "content": llm_client._system_prompt()}, *history]
    result = _run_complete(service, messages)

    assert set(result.data.model_dump()) == set(SymptomChatResponse.model_fields)
    assert result.data.emergency is False
    assert result.data.emergency_categories == []
    for body in bodies:
        assert body["messages"] == messages
        assert "never erases symptom information" in body["messages"][0]["content"]

    # Also verify the /chat route forwards the full history unchanged.
    seen_chat: list[list[dict[str, str]]] = []

    def chat_handler(request: httpx.Request) -> httpx.Response:
        seen_chat.append(json.loads(request.content)["messages"])
        return _completion(GOOD_REPLY)

    _configure_llm(monkeypatch, chat_handler)
    response = client.post("/chat", json={"messages": history})
    assert response.status_code == 200
    assert seen_chat[0][0]["role"] == "system"
    forwarded = seen_chat[0][1:]
    assert forwarded[0] == history[0]
    assert forwarded[1]["role"] == "assistant"
    assert json.loads(forwarded[1]["content"])["reply"] == history[1]["content"]
    assert forwarded[2] == history[2]

