"""Tests for strict JSON Schema structured outputs from OpenRouter."""

import json
from pathlib import Path
import sys

import httpx
from fastapi.testclient import TestClient
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import app  # noqa: E402
from services import llm_client  # noqa: E402
from tests.test_chat import FOLLOW_UP, STRICT_METADATA, SUMMARY, _configure_llm, _mock_sleep  # noqa: E402

client = TestClient(app)


def _strict_body(request: httpx.Request) -> dict:
    body = json.loads(request.content)
    assert body["response_format"]["type"] == "json_schema"
    assert body["response_format"]["json_schema"]["strict"] is True
    assert body["response_format"]["json_schema"]["schema"]["additionalProperties"] is False
    return body


def _completion(
    content: object,
    finish_reason: str | None = None,
    refusal: str | None = None,
) -> httpx.Response:
    message: dict[str, object] = {"content": content}
    if refusal is not None:
        message["refusal"] = refusal
    choice: dict[str, object] = {"message": message}
    if finish_reason is not None:
        choice["finish_reason"] = finish_reason
    return httpx.Response(200, json={"model": "first-model", "choices": [choice]})


def test_strict_schema_is_derived_from_existing_pydantic_models() -> None:
    from services.llm import strict_json_schema

    schema = strict_json_schema(llm_client.SymptomChatResponse)
    assert "$defs" not in schema
    assert "$ref" not in json.dumps(schema)
    assert schema["additionalProperties"] is False
    assert set(schema["properties"]) == set(llm_client.SymptomChatResponse.model_fields)
    assert schema["required"] == list(schema["properties"])

    summary_schema = next(
        variant
        for variant in schema["properties"]["symptom_summary"]["anyOf"]
        if variant.get("type") == "object"
    )
    assert summary_schema["additionalProperties"] is False
    assert set(summary_schema["properties"]) == set(llm_client.SymptomSummary.model_fields)
    assert summary_schema["required"] == list(summary_schema["properties"])
    assert summary_schema["properties"]["onset"] == {
        "enum": ["sudden", "gradual", None],
        "type": ["string", "null"],
    }
    assert summary_schema["properties"]["severity"] == {
        "enum": ["mild", "moderate", "severe", None],
        "type": ["string", "null"],
    }
    assert summary_schema["properties"]["body_location"] == {"type": ["string", "null"]}
    assert summary_schema["properties"]["recent_change"] == {
        "type": ["boolean", "null"]
    }
    assert schema["properties"]["reply"] == {"type": "string"}
    assert schema["properties"]["needs_more_info"] == {"type": "boolean"}
    assert schema["properties"]["emergency"] == {"type": "boolean"}
    assert schema["properties"]["emergency_categories"] == {
        "items": {"type": "string"},
        "type": "array",
    }


def test_openrouter_adapter_builds_strict_body() -> None:
    from services.llm import strict_json_schema
    from services.llm.contracts import LLMRequest, ProviderConfig
    from services.llm.providers import OpenRouterAdapter

    adapter = OpenRouterAdapter(
        ProviderConfig("openrouter", "test-key", "https://llm.example/api/v1", "first-model")
    )
    request = LLMRequest(
        messages=({"role": "user", "content": "I have a rash."},),
        response_schema=llm_client.STRICT_RESPONSE_SCHEMA,
        response_model=llm_client.SymptomChatResponse,
        schema_name=llm_client.RESPONSE_SCHEMA_NAME,
        request_id="test-id",
    )
    body = adapter.build_body(request)
    assert body["temperature"] == 0.2
    assert body["max_tokens"] == 2048
    assert body["model"] == "first-model"
    assert body["messages"] == [{"role": "user", "content": "I have a rash."}]
    assert body["provider"] == {"require_parameters": True}
    response_format = body["response_format"]
    assert response_format["type"] == "json_schema"
    assert response_format["json_schema"]["name"] == "symptom_chat_response"
    assert response_format["json_schema"]["strict"] is True
    assert response_format["json_schema"]["schema"] == strict_json_schema(
        llm_client.SymptomChatResponse
    )


def test_system_prompt_matches_strict_schema_and_preserves_safety_rules() -> None:
    prompt = llm_client._system_prompt()
    assert prompt.startswith("v6")
    assert "health screening aid" in prompt
    assert "not a doctor" in prompt
    assert "Never diagnose" in prompt
    assert "A greeting, thanks, or test message never erases symptom information" in prompt
    for field in llm_client.SymptomChatResponse.model_fields:
        assert f'"{field}"' in prompt
    assert '"emergency": false' in prompt
    assert '"emergency_categories": []' in prompt
    assert '"missing_fields": []' in prompt


@pytest.mark.parametrize("payload", [FOLLOW_UP, SUMMARY])
def test_parse_structured_response_accepts_valid_payloads(payload: dict) -> None:
    parsed = llm_client.parse_structured_response(json.dumps(payload))
    assert parsed == llm_client.SymptomChatResponse.model_validate(payload)


def _bad_payloads() -> list[object]:
    summary = SUMMARY["symptom_summary"]
    return [
        "not json",
        "{truncated",
        "[]",
        "null",
        '"plain text"',
        {key: value for key, value in FOLLOW_UP.items() if key != "emergency"},
        {key: value for key, value in FOLLOW_UP.items() if key != "symptom_summary"},
        {key: value for key, value in FOLLOW_UP.items() if key != "emergency_categories"},
        {**FOLLOW_UP, "emergency": "false"},
        {**FOLLOW_UP, "needs_more_info": "true"},
        {**FOLLOW_UP, "reply": ""},
        {**FOLLOW_UP, "reply": "x" * 2001},
        {**FOLLOW_UP, "": "unexpected empty key"},
        {**FOLLOW_UP, "extra_field": "not allowed"},
        {**FOLLOW_UP, "symptom_summary": summary},
        {**SUMMARY, "symptom_summary": {**summary, "": "empty key"}},
        {**SUMMARY, "symptom_summary": {**summary, "extra": "not allowed"}},
        {
            key: value
            for key, value in SUMMARY.items()
            if key != "symptom_summary"
        },
        {**SUMMARY, "symptom_summary": {k: v for k, v in summary.items() if k != "concerns"}},
        {**SUMMARY, "symptom_summary": {**summary, "onset": "unknown"}},
        {**SUMMARY, "symptom_summary": {**summary, "recent_change": "yes"}},
        {**SUMMARY, "symptom_summary": {**summary, "red_flags": "chest pain"}},
        {**SUMMARY, "emergency_categories": [1]},
    ]


@pytest.mark.parametrize("payload", _bad_payloads())
def test_parse_structured_response_rejects_invalid_payloads(payload: object) -> None:
    content = payload if isinstance(payload, str) else json.dumps(payload)
    with pytest.raises(llm_client.LLMServiceError):
        llm_client.parse_structured_response(content)


@pytest.mark.parametrize(
    ("content", "finish_reason", "refusal"),
    [
        ("not json", "length", None),
        (None, "content_filter", None),
        (None, None, "I cannot answer that."),
        ("   ", None, None),
    ],
)
def test_refusal_and_incomplete_completions_return_generic_502(
    monkeypatch,
    content: str | None,
    finish_reason: str | None,
    refusal: str | None,
) -> None:
    delays = _mock_sleep(monkeypatch)
    _configure_llm(
        monkeypatch,
        lambda request: _completion(content, finish_reason=finish_reason, refusal=refusal),
        models="first-model",
    )
    response = client.post(
        "/chat", json={"messages": [{"role": "user", "content": "I have a rash."}]}
    )

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "LLM_PROVIDER_ERROR"
    assert response.json()["error"]["message"] == llm_client.GENERIC_UPSTREAM_MESSAGE
    assert delays == [5]


def test_incompatible_primary_model_fails_loudly_and_failover_keeps_strict_schema(monkeypatch) -> None:
    delays = _mock_sleep(monkeypatch)
    models: list[str] = []
    bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = _strict_body(request)
        bodies.append(body)
        models.append(body["model"])
        if body["model"] == "unsupported-model":
            return httpx.Response(
                404,
                json={"error": {"code": "no_endpoints_found", "message": "private details"}},
            )
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler, models="unsupported-model,supported-model")
    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have a rash."}]})

    assert response.status_code == 200
    assert response.json() == {**FOLLOW_UP, **STRICT_METADATA}
    assert models == ["unsupported-model", "unsupported-model", "supported-model"]
    assert delays == [5]
    assert all(body["provider"] == {"require_parameters": True} for body in bodies[:2])
    assert "provider" not in bodies[-1]


def test_all_models_incompatible_return_generic_502_without_downgrade(monkeypatch, caplog) -> None:
    delays = _mock_sleep(monkeypatch)
    models: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = _strict_body(request)
        models.append(body["model"])
        return httpx.Response(
            404,
            json={"error": {"code": "no_endpoints_found", "message": "private details"}},
        )

    _configure_llm(monkeypatch, handler, models="unsupported-model,other-model")
    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have a rash."}]})

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "LLM_PROVIDER_ERROR"
    assert response.json()["error"]["message"] == llm_client.GENERIC_UPSTREAM_MESSAGE
    assert "private details" not in response.text
    assert "private details" not in caplog.text
    assert "error_code=no_endpoints_found" in caplog.text
    assert models == ["unsupported-model", "unsupported-model", "other-model"]
    assert delays == [5]


def test_greeting_after_symptom_context_keeps_conversation_and_full_json_shape(monkeypatch) -> None:
    history = [
        {"role": "user", "content": "I have a changing dark spot on my left forearm."},
        {"role": "assistant", "content": "Has the spot bled, itched, or become painful?"},
        {"role": "user", "content": "hey"},
    ]
    seen_messages: list[dict[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = _strict_body(request)
        nonlocal seen_messages
        seen_messages = body["messages"]
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    response = client.post("/chat", json={"messages": history})

    assert response.status_code == 200
    assert set(response.json()) == set(llm_client.SymptomChatResponse.model_fields)
    assert response.json()["symptom_summary"] is None
    assert seen_messages[0]["role"] == "system"
    assert "never erases symptom information" in seen_messages[0]["content"]
    forwarded = seen_messages[1:]
    assert forwarded[0] == history[0]
    assert forwarded[1]["role"] == "assistant"
    assert json.loads(forwarded[1]["content"])["reply"] == history[1]["content"]
    assert forwarded[2] == history[2]


def test_greeting_only_response_has_full_required_json_shape(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        _strict_body(request)
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    response = client.post("/chat", json={"messages": [{"role": "user", "content": "hey"}]})

    assert response.status_code == 200
    assert set(response.json()) == set(llm_client.SymptomChatResponse.model_fields)
    assert response.json()["emergency"] is False
    assert response.json()["emergency_categories"] == []



