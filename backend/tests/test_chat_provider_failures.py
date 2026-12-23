import json

import httpx
from fastapi.testclient import TestClient

from main import app
from services.llm.contracts import ProviderConfig
from services.llm.service import LLMService

VALID_FOLLOWUP = {
    "reply": "Where exactly is the spot, and how long has it been there? Has it changed in size or shape, and has it bled, itched, or been painful?",
    "needs_more_info": True,
    "symptom_summary": None,
    "emergency": False,
    "emergency_categories": [],
}


def _service(handler, *, fallback_attempts=1):
    transport = httpx.MockTransport(handler)
    configs = (
        ProviderConfig(
            name="openrouter",
            api_key="test-openrouter",
            base_url="https://openrouter.test/v1",
            model="or-model",
            timeout_seconds=5.0,
        ),
        ProviderConfig(
            name="groq",
            api_key="test-groq",
            base_url="https://groq.test/v1",
            model="openai/gpt-oss-120b",
            timeout_seconds=5.0,
        ),
    )
    return LLMService(
        configs,
        client_factory=lambda timeout: httpx.AsyncClient(transport=transport, timeout=timeout),
        max_attempts_per_provider=2,
        max_fallback_attempts=fallback_attempts,
        total_deadline_seconds=30.0,
        backoff_base_seconds=0.0,
        backoff_jitter_seconds=0.0,
        max_tokens=2048,
    )


def test_429_then_json_validate_failed_then_valid_returns_200(monkeypatch):
    calls: list[str] = []

    def handler(request: httpx.Request):
        url = str(request.url)
        calls.append(url)
        if "openrouter.test" in url:
            return httpx.Response(
                429,
                json={"error": {"message": "rate limited", "code": 429}},
                request=request,
            )
        groq_calls = [c for c in calls if "groq.test" in c]
        if len(groq_calls) == 1:
            return httpx.Response(
                400,
                json={
                    "error": {
                        "message": "json validate failed",
                        "code": "json_validate_failed",
                        "failed_generation": "not json",
                    }
                },
                request=request,
            )
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {"content": json.dumps(VALID_FOLLOWUP)},
                        "finish_reason": "stop",
                    }
                ]
            },
            request=request,
        )

    monkeypatch.setattr("services.llm_client.create_llm_service", lambda: _service(handler))
    client = TestClient(app)
    resp = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "I have a mole on my arm for 3 months."}]},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["needs_more_info"] is True
    assert body["emergency"] is False
    assert body["reply"] == VALID_FOLLOWUP["reply"]
    assert len([c for c in calls if "groq.test" in c]) == 2


def test_json_validate_failed_twice_returns_502(monkeypatch):
    calls: list[str] = []

    def handler(request: httpx.Request):
        url = str(request.url)
        calls.append(url)
        if "openrouter.test" in url:
            return httpx.Response(
                429,
                json={"error": {"message": "rate limited", "code": 429}},
                request=request,
            )
        return httpx.Response(
            400,
            json={
                "error": {
                    "message": "json validate failed",
                    "code": "json_validate_failed",
                    "failed_generation": "plain text",
                }
            },
            request=request,
        )

    monkeypatch.setattr("services.llm_client.create_llm_service", lambda: _service(handler))
    client = TestClient(app)
    resp = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "I have a mole on my arm for 3 months."}]},
    )

    assert resp.status_code == 502
    assert resp.json()["error"]["code"] == "LLM_PROVIDER_ERROR"
    assert len([c for c in calls if "groq.test" in c]) == 2
    # No failed_generation leaks to client
    assert "plain text" not in resp.text
    assert "failed_generation" not in resp.text


def test_unrelated_400_is_not_retried(monkeypatch):
    calls: list[str] = []

    def handler(request: httpx.Request):
        url = str(request.url)
        calls.append(url)
        if "openrouter.test" in url:
            return httpx.Response(
                429,
                json={"error": {"message": "rate limited", "code": 429}},
                request=request,
            )
        return httpx.Response(
            400,
            json={"error": {"message": "bad request", "code": "invalid_request_error"}},
            request=request,
        )

    monkeypatch.setattr("services.llm_client.create_llm_service", lambda: _service(handler))
    client = TestClient(app)
    resp = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "I have a mole on my arm for 3 months."}]},
    )

    assert resp.status_code == 502
    assert len([c for c in calls if "groq.test" in c]) == 1


def test_emergency_text_returns_emergency_reply_when_providers_down(monkeypatch):
    calls: list[str] = []

    def handler(request: httpx.Request):
        calls.append(str(request.url))
        return httpx.Response(500, json={"error": {"message": "down"}}, request=request)

    monkeypatch.setattr("services.llm_client.create_llm_service", lambda: _service(handler))
    client = TestClient(app)
    resp = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "I have crushing chest pain right now."}]},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["emergency"] is True
    assert body["needs_more_info"] is False
    assert "emergency" in body["reply"].lower() or "emergency" in str(body).lower()
    assert calls == []  # emergency is handled server-side before LLM call
