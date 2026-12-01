"""Tests for the stateless symptom-intake chat endpoint."""

import json
from pathlib import Path
import sys

import httpx
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from main import app  # noqa: E402
from services import llm_client  # noqa: E402

client = TestClient(app)

FOLLOW_UP = {
    "reply": "Where on your body is the symptom located?",
    "needs_more_info": True,
    "symptom_summary": None,
}
SUMMARY = {
    "reply": "Thank you. Your symptom information has been summarized.",
    "needs_more_info": False,
    "symptom_summary": {
        "primary_symptoms": ["changing spot"],
        "body_location": "left forearm",
        "duration": "two weeks",
        "onset": "gradual",
        "severity": "mild",
        "recent_change": True,
        "bleeding_or_ulceration": False,
        "itching_or_pain": False,
        "red_flags": [],
    },
}


def _configure_llm(monkeypatch, handler) -> None:
    """Configure settings and a mock upstream transport for one test."""
    monkeypatch.setenv("LLM_API_KEY", "test-key")
    monkeypatch.setenv("LLM_BASE_URL", "https://llm.example/api/v1")
    monkeypatch.setenv("LLM_MODELS", "first-model,second-model")
    original_client = httpx.AsyncClient
    monkeypatch.setattr(
        llm_client,
        "create_llm_client",
        lambda timeout: original_client(transport=httpx.MockTransport(handler), timeout=timeout),
    )


def _completion(content: object, model: str = "first-model") -> httpx.Response:
    return httpx.Response(200, json={"model": model, "choices": [{"message": {"content": content}}]})


def test_valid_conversation_returns_follow_up_and_models_body(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert request.url == "https://llm.example/api/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer test-key"
        assert body["models"] == ["first-model", "second-model"]
        assert "model" not in body
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have a rash."}]})

    assert response.status_code == 200
    assert response.json() == FOLLOW_UP


def test_complete_info_returns_summary(monkeypatch) -> None:
    _configure_llm(monkeypatch, lambda request: _completion(json.dumps(SUMMARY)))

    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "A spot on my forearm changed slowly over two weeks."}]},
    )

    assert response.status_code == 200
    assert response.json() == SUMMARY


def test_invalid_json_then_valid_response_retries_once(monkeypatch) -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return _completion("not json")
        body = json.loads(request.content)
        assert body["messages"][-1]["content"] == "Return valid JSON only, matching the required schema."
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})

    assert response.status_code == 200
    assert calls == 2


def test_invalid_json_twice_returns_generic_502(monkeypatch) -> None:
    _configure_llm(monkeypatch, lambda request: _completion("not json"))

    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})

    assert response.status_code == 502
    assert "not json" not in response.text


def test_timeout_and_http_error_return_generic_502(monkeypatch) -> None:
    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("private upstream details", request=request)

    _configure_llm(monkeypatch, timeout_handler)
    timeout_response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})
    assert timeout_response.status_code == 502
    assert "private upstream details" not in timeout_response.text

    _configure_llm(monkeypatch, lambda request: httpx.Response(500, text="private upstream details"))
    error_response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})
    assert error_response.status_code == 502
    assert "private upstream details" not in error_response.text


def test_emergency_phrase_skips_llm(monkeypatch) -> None:
    def unexpected_call(request: httpx.Request) -> httpx.Response:
        raise AssertionError("The LLM must not be called for an emergency phrase")

    _configure_llm(monkeypatch, unexpected_call)
    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "I have chest pain."}]},
    )

    assert response.status_code == 200
    assert response.json()["needs_more_info"] is False
    assert response.json()["symptom_summary"]["red_flags"] == ["chest pain"]
    assert "emergency services" in response.json()["reply"]


def test_chat_request_validation_errors() -> None:
    assert client.post("/chat", json={"messages": []}).status_code == 422
    assert client.post(
        "/chat", json={"messages": [{"role": "user", "content": "x"}] * 21}
    ).status_code == 422
    assert client.post(
        "/chat", json={"messages": [{"role": "assistant", "content": "Question"}]}
    ).status_code == 422
    assert client.post(
        "/chat", json={"messages": [{"role": "user", "content": "x" * 2001}]}
    ).status_code == 422
