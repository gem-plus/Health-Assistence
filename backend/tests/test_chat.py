"""Tests for the stateless symptom-intake chat endpoint."""

import json
from pathlib import Path
import sys

import httpx
from fastapi.testclient import TestClient
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import app  # noqa: E402
from routes import chat as chat_route  # noqa: E402
from services import chat_service as chat_service_module, llm_client  # noqa: E402
from settings import Settings  # noqa: E402

client = TestClient(app)

STRICT_METADATA = {"emergency": False, "emergency_categories": []}
FOLLOW_UP = {
    "reply": "Where on your body is the symptom located?",
    "needs_more_info": True,
    "symptom_summary": None,
    **STRICT_METADATA,
}
SUMMARY = {
    "reply": chat_service_module.FALLBACK_SUMMARY_REPLY,
    "needs_more_info": False,
    **STRICT_METADATA,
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
        "concerns": [],
        "missing_fields": [],
    },
}
FOLLOW_UP_RESPONSE = {**FOLLOW_UP, "emergency": False, "emergency_categories": []}
SUMMARY_RESPONSE = {**SUMMARY, "emergency": False, "emergency_categories": []}


def _history_with_assistant_turns(count: int) -> list[dict[str, str]]:
    """Build a submitted history with `count` assistant follow-up questions."""
    messages: list[dict[str, str]] = []
    for index in range(count):
        messages.append({"role": "user", "content": f"Answer {index + 1} about the spot."})
        messages.append({"role": "assistant", "content": f"Question {index + 1}?"})
    messages.append({"role": "user", "content": "Yes, it darkened and bled a little."})
    return messages


def _configure_llm(monkeypatch, handler, models: str = "first-model,second-model") -> None:
    """Configure the provider chain and inject a mocked HTTP transport."""
    from services.llm import create_llm_service

    primary_model, *fallback_models = [m.strip() for m in models.split(",") if m.strip()]
    monkeypatch.setenv("PRIMARY_LLM_PROVIDER", "openrouter")
    monkeypatch.setenv("PRIMARY_LLM_MODEL", primary_model)
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    monkeypatch.setenv("OPENROUTER_BASE_URL", "https://llm.example/api/v1")
    monkeypatch.delenv("OPENROUTER_TIMEOUT_SECONDS", raising=False)
    monkeypatch.delenv("GROQ_TIMEOUT_SECONDS", raising=False)
    for name in ("FALLBACK_1_LLM_PROVIDER", "FALLBACK_1_LLM_MODEL",
                 "FALLBACK_2_LLM_PROVIDER", "FALLBACK_2_LLM_MODEL",
                 "FALLBACK_LLM_PROVIDER", "FALLBACK_LLM_MODEL"):
        monkeypatch.delenv(name, raising=False)
    if fallback_models:
        monkeypatch.setenv("FALLBACK_1_LLM_PROVIDER", "groq")
        monkeypatch.setenv("FALLBACK_1_LLM_MODEL", fallback_models[0])
        monkeypatch.setenv("GROQ_API_KEY", "test-key")
        monkeypatch.setenv("GROQ_BASE_URL", "https://llm.example/api/v1")
    else:
        monkeypatch.setenv("FALLBACK_1_LLM_PROVIDER", "")
        monkeypatch.setenv("FALLBACK_1_LLM_MODEL", "")
        monkeypatch.setenv("FALLBACK_2_LLM_PROVIDER", "")
        monkeypatch.setenv("FALLBACK_2_LLM_MODEL", "")
    monkeypatch.setenv("LLM_TIMEOUT_SECONDS", "30")
    monkeypatch.setenv("LLM_MAX_ATTEMPTS", "2")
    monkeypatch.setenv("LLM_FALLBACK_MAX_ATTEMPTS", "1")
    monkeypatch.setenv("LLM_TOTAL_DEADLINE_SECONDS", "75")
    monkeypatch.setenv("LLM_BACKOFF_BASE_SECONDS", "5")
    monkeypatch.setenv("LLM_BACKOFF_JITTER_SECONDS", "0")
    monkeypatch.setenv("LLM_FALLBACK_ENABLED", "true")
    original_client = httpx.AsyncClient
    client_factory = lambda timeout: original_client(
        transport=httpx.MockTransport(handler), timeout=timeout
    )
    monkeypatch.setattr(
        llm_client,
        "create_llm_service",
        lambda: create_llm_service(client_factory=client_factory),
    )


def _mock_sleep(monkeypatch) -> list[float]:
    """Capture retry delays without waiting during tests."""
    from services.llm import fallback_manager

    delays: list[float] = []

    async def fake_sleep(delay: float) -> None:
        delays.append(delay)

    monkeypatch.setattr(fallback_manager.asyncio, "sleep", fake_sleep)
    return delays


def _completion(content: object, model: str = "first-model") -> httpx.Response:
    return httpx.Response(200, json={"model": model, "choices": [{"message": {"content": content}}]})


def test_valid_conversation_returns_follow_up_and_models_body(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert request.url == "https://llm.example/api/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer test-key"
        assert body["model"] == "first-model"
        assert "models" not in body
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have a rash."}]})

    assert response.status_code == 200
    assert response.json() == FOLLOW_UP_RESPONSE


def test_complete_info_returns_summary(monkeypatch) -> None:
    _configure_llm(monkeypatch, lambda request: _completion(json.dumps(SUMMARY)))

    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "A spot on my forearm changed slowly over two weeks."}]},
    )

    assert response.status_code == 200
    assert response.json() == SUMMARY_RESPONSE


def test_invalid_json_then_valid_response_retries_once(monkeypatch) -> None:
    calls = 0
    delays = _mock_sleep(monkeypatch)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        body = json.loads(request.content)
        assert body["model"] == "first-model"
        if calls == 1:
            return _completion("not json")
        assert body["messages"][-1]["content"] == "I have pain."
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})

    assert response.status_code == 200
    assert calls == 2
    assert delays == [5]


def test_invalid_json_twice_returns_generic_502(monkeypatch) -> None:
    delays = _mock_sleep(monkeypatch)
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return _completion("not json")

    _configure_llm(monkeypatch, handler)

    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})

    assert response.status_code == 502
    assert "not json" not in response.text
    assert calls == 3
    assert delays == [5]


def test_invalid_schema_retries_primary_then_uses_fallback(monkeypatch) -> None:
    delays = _mock_sleep(monkeypatch)
    models: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        model = json.loads(request.content)["model"]
        models.append(model)
        if len(models) < 3:
            return _completion(
                json.dumps({**FOLLOW_UP, "needs_more_info": "not a boolean"})
            )
        return _completion(json.dumps(FOLLOW_UP), model=model)

    _configure_llm(monkeypatch, handler)
    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})

    assert response.status_code == 200
    assert models == ["first-model", "first-model", "second-model"]
    assert delays == [5]


def test_primary_failure_retries_then_uses_fallback_model(monkeypatch) -> None:
    delays = _mock_sleep(monkeypatch)
    models: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        model = json.loads(request.content)["model"]
        models.append(model)
        if len(models) < 3:
            return httpx.Response(503)
        return _completion(json.dumps(FOLLOW_UP), model=model)

    _configure_llm(monkeypatch, handler)
    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})

    assert response.status_code == 200
    assert models == ["first-model", "first-model", "second-model"]
    assert delays == [5]


def test_primary_failure_without_fallback_returns_generic_502(monkeypatch) -> None:
    delays = _mock_sleep(monkeypatch)
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(503)

    _configure_llm(monkeypatch, handler, models="first-model")
    response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})

    assert response.status_code == 502
    assert response.json() == {
        "success": False,
        "error": {
            "code": "LLM_PROVIDER_ERROR",
            "message": llm_client.GENERIC_UPSTREAM_MESSAGE,
            "details": None,
        },
    }
    assert calls == 2
    assert delays == [5]


def test_timeout_and_http_error_return_generic_502(monkeypatch, caplog) -> None:
    delays = _mock_sleep(monkeypatch)
    timeout_calls = 0

    def timeout_handler(request: httpx.Request) -> httpx.Response:
        nonlocal timeout_calls
        timeout_calls += 1
        raise httpx.ReadTimeout("private upstream details", request=request)

    _configure_llm(monkeypatch, timeout_handler)
    timeout_response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})
    assert timeout_response.status_code == 502
    assert "private upstream details" not in timeout_response.text
    assert timeout_calls == 3

    http_calls = 0

    def http_error_handler(request: httpx.Request) -> httpx.Response:
        nonlocal http_calls
        http_calls += 1
        return httpx.Response(500, text="private upstream details")

    _configure_llm(monkeypatch, http_error_handler)
    error_response = client.post("/chat", json={"messages": [{"role": "user", "content": "I have pain."}]})
    assert error_response.status_code == 502
    assert "private upstream details" not in error_response.text
    assert http_calls == 3
    assert "private upstream details" not in caplog.text
    assert "model=second-model" in caplog.text
    assert delays == [5, 5]


def test_emergency_phrase_skips_llm(monkeypatch) -> None:
    def unexpected_call(request: httpx.Request) -> httpx.Response:
        raise AssertionError("The LLM must not be called for an emergency phrase")

    _configure_llm(monkeypatch, unexpected_call)
    monkeypatch.delenv("EMERGENCY_NUMBER_TEXT", raising=False)
    monkeypatch.setattr(chat_service_module, "get_settings", lambda: Settings(_env_file=None))
    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "I have chest pain."}]},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["needs_more_info"] is False
    assert body["emergency"] is True
    assert body["emergency_categories"] == ["chest pain"]
    assert body["symptom_summary"]["red_flags"] == ["chest pain"]
    assert "emergency services" in body["reply"]
    assert "your local emergency number" in body["reply"]
    assert "nearest emergency department immediately" in body["reply"]
    assert "Do not wait for this tool" in body["reply"]


@pytest.mark.parametrize(
    ("text", "expected_category"),
    [
        ("chestpain", "chest pain"),
        ("chest  pain", "chest pain"),
        ("CHEST PAIN!!", "chest pain"),
        ("CHEST-PAIN!!", "chest pain"),
        ("chést päin", "chest pain"),
        ("I can't breathe", "trouble breathing"),
        ("I cant breathe properly", "trouble breathing"),
        ("having shortness of breath", "trouble breathing"),
        ("crushing chest pressure", "chest pain"),
        ("I think it is a heart attack", "chest pain"),
        ("he passed out", "loss of consciousness"),
        ("she is unconscious", "loss of consciousness"),
        ("coughing blood this morning", "severe bleeding"),
        ("feeling suicidal", "thoughts of self-harm"),
    ],
)
def test_emergency_normalization_and_variants_skip_llm(
    monkeypatch, text: str, expected_category: str
) -> None:
    def unexpected_call(request: httpx.Request) -> httpx.Response:
        raise AssertionError("The LLM must not be called for an emergency phrase")

    _configure_llm(monkeypatch, unexpected_call)
    response = client.post("/chat", json={"messages": [{"role": "user", "content": text}]})

    assert response.status_code == 200
    body = response.json()
    assert body["needs_more_info"] is False
    assert body["emergency"] is True
    assert body["emergency_categories"] == [expected_category]
    assert body["symptom_summary"]["red_flags"] == [expected_category]
    assert "emergency services" in body["reply"]


def test_emergency_in_first_turn_of_four_turn_conversation_still_fires(monkeypatch) -> None:
    def unexpected_call(request: httpx.Request) -> httpx.Response:
        raise AssertionError("The LLM must not be called when an earlier turn matched")

    _configure_llm(monkeypatch, unexpected_call)
    response = client.post(
        "/chat",
        json={
            "messages": [
                {"role": "user", "content": "I started having chest pain an hour ago."},
                {"role": "assistant", "content": "Are you having any other symptoms?"},
                {"role": "user", "content": "Also a small rash on my arm."},
                {"role": "assistant", "content": "How long has the rash been there?"},
                {"role": "user", "content": "About two days."},
            ]
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["needs_more_info"] is False
    assert body["emergency"] is True
    assert body["emergency_categories"] == ["chest pain"]
    assert body["symptom_summary"]["red_flags"] == ["chest pain"]
    assert "emergency services" in body["reply"]


def test_emergency_in_middle_turn_still_fires(monkeypatch) -> None:
    def unexpected_call(request: httpx.Request) -> httpx.Response:
        raise AssertionError("The LLM must not be called when a middle turn matched")

    _configure_llm(monkeypatch, unexpected_call)
    response = client.post(
        "/chat",
        json={
            "messages": [
                {"role": "user", "content": "I have a rash on my shoulder."},
                {"role": "assistant", "content": "Are you experiencing anything else?"},
                {"role": "user", "content": "Yes, I can't breathe well right now."},
                {"role": "assistant", "content": "Can you tell me more?"},
                {"role": "user", "content": "It started this morning."},
            ]
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["needs_more_info"] is False
    assert body["emergency"] is True
    assert body["emergency_categories"] == ["trouble breathing"]
    assert body["symptom_summary"]["red_flags"] == ["trouble breathing"]
    assert "emergency services" in body["reply"]


def test_non_emergency_message_calls_llm(monkeypatch) -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    response = client.post(
        "/chat",
        json={
            "messages": [
                {"role": "user", "content": "My chest of drawers fell on my foot."}
            ]
        },
    )

    assert response.status_code == 200
    assert calls == 1
    assert response.json() == FOLLOW_UP_RESPONSE


def test_llm_red_flag_replaces_reply_and_keeps_summary(monkeypatch) -> None:
    llm_summary = {
        **SUMMARY["symptom_summary"],
        "red_flags": ["chest pain"],
    }
    llm_payload = {
        "reply": "Thanks, I have what I need.",
        "needs_more_info": False,
        **STRICT_METADATA,
        "symptom_summary": llm_summary,
    }
    _configure_llm(monkeypatch, lambda request: _completion(json.dumps(llm_payload)))
    monkeypatch.setenv("EMERGENCY_NUMBER_TEXT", "112")

    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "I feel pressure in my upper torso."}]},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["needs_more_info"] is False
    assert body["emergency"] is True
    assert body["emergency_categories"] == ["chest pain"]
    assert body["symptom_summary"] == llm_summary
    assert body["reply"] != "Thanks, I have what I need."
    assert "emergency services (112)" in body["reply"]
    assert "nearest emergency department immediately" in body["reply"]
    assert "Do not wait for this tool" in body["reply"]


def test_emergency_number_text_setting_is_used(monkeypatch) -> None:
    monkeypatch.setenv("EMERGENCY_NUMBER_TEXT", "911")

    def unexpected_call(request: httpx.Request) -> httpx.Response:
        raise AssertionError("The LLM must not be called for an emergency phrase")

    _configure_llm(monkeypatch, unexpected_call)
    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "chest pain"}]},
    )

    assert response.status_code == 200
    assert "emergency services (911)" in response.json()["reply"]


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


def test_non_emergency_concerns_do_not_set_emergency(monkeypatch) -> None:
    concerns = ["recent darkening", "bleeding", "bruise pain"]
    llm_payload = {
        "reply": "Thanks, that is enough for me to summarize.",
        "needs_more_info": False,
        **STRICT_METADATA,
        "symptom_summary": {
            **SUMMARY["symptom_summary"],
            "recent_change": True,
            "bleeding_or_ulceration": True,
            "red_flags": [],
            "concerns": concerns,
        },
    }
    _configure_llm(monkeypatch, lambda request: _completion(json.dumps(llm_payload)))

    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "My arm spot darkened recently and bled a little."}]},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["needs_more_info"] is False
    assert body["emergency"] is False
    assert body["emergency_categories"] == []
    assert body["reply"] == chat_service_module.FALLBACK_SUMMARY_REPLY
    assert "enough" not in body["reply"].casefold()
    assert body["symptom_summary"]["red_flags"] == []
    assert body["symptom_summary"]["concerns"] == concerns
    assert body["symptom_summary"]["missing_fields"] == []


def test_llm_non_emergency_red_flags_are_sanitized(monkeypatch) -> None:
    concerns = ["recent darkening", "bleeding"]
    llm_payload = {
        "reply": "Thanks, that is enough for me to summarize.",
        "needs_more_info": False,
        **STRICT_METADATA,
        "symptom_summary": {
            **SUMMARY["symptom_summary"],
            "red_flags": ["recent darkening", "bleeding", "bruise pain"],
            "concerns": concerns,
        },
    }
    _configure_llm(monkeypatch, lambda request: _completion(json.dumps(llm_payload)))

    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "A dark spot on my arm recently started bleeding."}]},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["emergency"] is False
    assert body["emergency_categories"] == []
    assert body["symptom_summary"]["red_flags"] == []
    assert body["symptom_summary"]["concerns"] == concerns
    assert body["reply"] == chat_service_module.FALLBACK_SUMMARY_REPLY
    assert "enough" not in body["reply"].casefold()


def test_llm_reply_wording_alone_cannot_set_emergency(monkeypatch) -> None:
    llm_payload = {
        "reply": "This sounds urgent, please seek care right away.",
        "needs_more_info": False,
        **STRICT_METADATA,
        "symptom_summary": {
            **SUMMARY["symptom_summary"],
            "red_flags": [],
            "concerns": ["recent darkening"],
        },
    }
    _configure_llm(monkeypatch, lambda request: _completion(json.dumps(llm_payload)))

    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "My arm spot has darkened recently."}]},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["emergency"] is False
    assert body["emergency_categories"] == []
    assert body["reply"] == chat_service_module.FALLBACK_SUMMARY_REPLY
    assert "enough" not in body["reply"].casefold()


def test_llm_emergency_category_sanitizes_mixed_flags_and_sets_emergency(monkeypatch) -> None:
    llm_payload = {
        "reply": "Thanks, that is enough for me to summarize.",
        "needs_more_info": False,
        **STRICT_METADATA,
        "symptom_summary": {
            **SUMMARY["symptom_summary"],
            "red_flags": ["recent darkening", "loss of consciousness"],
            "concerns": ["recent darkening"],
        },
    }
    _configure_llm(monkeypatch, lambda request: _completion(json.dumps(llm_payload)))
    monkeypatch.setenv("EMERGENCY_NUMBER_TEXT", "112")

    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "I felt faint and my spot darkened."}]},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["emergency"] is True
    assert body["emergency_categories"] == ["loss of consciousness"]
    assert body["symptom_summary"]["red_flags"] == ["loss of consciousness"]
    assert body["symptom_summary"]["concerns"] == ["recent darkening"]
    assert "emergency services (112)" in body["reply"]
    assert body["reply"] != llm_payload["reply"]


def test_guard_phrase_chestpain_sets_emergency_without_calling_llm(monkeypatch) -> None:
    def unexpected_call(request: httpx.Request) -> httpx.Response:
        raise AssertionError("The LLM must not be called for a guard phrase")

    _configure_llm(monkeypatch, unexpected_call)
    response = client.post(
        "/chat", json={"messages": [{"role": "user", "content": "chestpain"}]}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["emergency"] is True
    assert body["emergency_categories"] == ["chest pain"]
    assert body["symptom_summary"]["red_flags"] == ["chest pain"]
    assert body["needs_more_info"] is False
    assert "emergency services" in body["reply"]


def test_followup_cap_sends_limit_reached_note(monkeypatch) -> None:
    cap = Settings(_env_file=None).max_followup_questions
    assert cap == 4
    seen_notes: list[dict[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        messages = json.loads(request.content)["messages"]
        seen_notes.append(messages[1])
        return _completion(json.dumps(SUMMARY))

    _configure_llm(monkeypatch, handler)
    response = client.post(
        "/chat", json={"messages": _history_with_assistant_turns(cap)}
    )

    assert response.status_code == 200
    assert seen_notes == [
        {
            "role": "system",
            "content": (
                "The follow-up limit is reached. Return needs_more_info=false and a "
                "symptom_summary now, using null for anything unknown. "
                "Do not ask another question."
            ),
        }
    ]
    assert response.json() == SUMMARY_RESPONSE


def test_followup_cap_below_limit_does_not_send_note(monkeypatch) -> None:
    cap = Settings(_env_file=None).max_followup_questions
    seen_note = False

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal seen_note
        messages = json.loads(request.content)["messages"]
        seen_note = any(
            message["role"] == "system"
            and message["content"] == chat_service_module.FOLLOWUP_LIMIT_NOTE
            for message in messages
        )
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    response = client.post(
        "/chat", json={"messages": _history_with_assistant_turns(cap - 1)}
    )

    assert response.status_code == 200
    assert seen_note is False
    assert response.json() == FOLLOW_UP_RESPONSE


def test_followup_cap_stubborn_llm_retries_once_then_summarizes(monkeypatch) -> None:
    cap = Settings(_env_file=None).max_followup_questions
    calls = 0
    notes: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        messages = json.loads(request.content)["messages"]
        notes.append(messages[1]["content"])
        return _completion(json.dumps(FOLLOW_UP if calls == 1 else SUMMARY))

    _configure_llm(monkeypatch, handler)
    response = client.post(
        "/chat", json={"messages": _history_with_assistant_turns(cap)}
    )

    assert response.status_code == 200
    assert calls == 2
    assert all(note == chat_service_module.FOLLOWUP_LIMIT_NOTE for note in notes)
    assert response.json() == SUMMARY_RESPONSE


def test_followup_cap_stubborn_llm_falls_back_to_neutral_empty_summary(monkeypatch) -> None:
    cap = Settings(_env_file=None).max_followup_questions
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return _completion(
            json.dumps({**FOLLOW_UP, "reply": "This is urgent, tell me more."})
        )

    _configure_llm(monkeypatch, handler)
    response = client.post(
        "/chat", json={"messages": _history_with_assistant_turns(cap)}
    )

    assert response.status_code == 200
    assert calls == 2
    body = response.json()
    assert body["needs_more_info"] is False
    assert body["emergency"] is False
    assert body["emergency_categories"] == []
    assert body["reply"].startswith("Thanks. I could not collect everything (")
    assert "urgent" not in body["reply"].casefold()
    assert "enough" not in body["reply"].casefold()
    assert body["symptom_summary"] == {
        "primary_symptoms": [],
        "body_location": None,
        "duration": None,
        "onset": None,
        "severity": None,
        "recent_change": None,
        "bleeding_or_ulceration": None,
        "itching_or_pain": None,
        "red_flags": [],
        "concerns": [],
        "missing_fields": [
            "body_location",
            "duration",
            "recent_change",
            "bleeding_or_ulceration / itching_or_pain",
        ],
    }


def test_followup_cap_upstream_error_on_retry_falls_back(monkeypatch) -> None:
    cap = Settings(_env_file=None).max_followup_questions
    delays = _mock_sleep(monkeypatch)
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return _completion(json.dumps(FOLLOW_UP))
        return httpx.Response(503)

    _configure_llm(monkeypatch, handler)
    response = client.post(
        "/chat", json={"messages": _history_with_assistant_turns(cap)}
    )

    assert response.status_code == 200
    assert calls == 4
    assert delays == [5]
    body = response.json()
    assert body["needs_more_info"] is False
    assert body["emergency"] is False
    assert body["emergency_categories"] == []
    assert body["reply"].startswith("Thanks. I could not collect everything (")
    assert "enough" not in body["reply"].casefold()
    assert body["symptom_summary"]["concerns"] == []
    assert body["symptom_summary"]["red_flags"] == []
    assert len(body["symptom_summary"]["missing_fields"]) == 4


@pytest.mark.parametrize(
    ("text", "expected_trivial"),
    [
        ("Hello!!", True),
        (" HI ", True),
        ("ok.", True),
        ("12345!!!", True),
        ("thank you", True),
        ("hi doctor my arm hurts", False),
    ],
)
def test_trivial_user_message_detection(text: str, expected_trivial: bool) -> None:
    assert chat_service_module._is_trivial_user_message(text) is expected_trivial


def test_trivial_greeting_history_does_not_use_followup_cap(monkeypatch) -> None:
    seen_notes: list[str] = []
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        messages = json.loads(request.content)["messages"]
        seen_notes.extend(
            message["content"] for message in messages if message["role"] == "system"
        )
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    response = client.post(
        "/chat",
        json={
            "messages": [
                {"role": "user", "content": "hi"},
                {"role": "user", "content": "hello"},
                {"role": "user", "content": "sup"},
                {"role": "user", "content": "hey"},
                {"role": "user", "content": "black patch in chest"},
            ]
        },
    )

    assert response.status_code == 200
    assert calls == 1
    assert all(note != chat_service_module.FOLLOWUP_LIMIT_NOTE for note in seen_notes)
    assert response.json() == FOLLOW_UP_RESPONSE


def test_assistant_greetings_do_not_use_followup_cap(monkeypatch) -> None:
    seen_notes: list[str] = []
    cap = Settings(_env_file=None).max_followup_questions

    def handler(request: httpx.Request) -> httpx.Response:
        messages = json.loads(request.content)["messages"]
        seen_notes.extend(
            message["content"] for message in messages if message["role"] == "system"
        )
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    history: list[dict[str, str]] = []
    for greeting in ("hi", "hello", "hey"):
        history.append({"role": "user", "content": greeting})
        history.append({"role": "assistant", "content": "Hello, what symptom brings you here?"})
    history.append({"role": "user", "content": "black patch in chest"})

    response = client.post("/chat", json={"messages": history})

    assert response.status_code == 200
    assert all(note != chat_service_module.FOLLOWUP_LIMIT_NOTE for note in seen_notes)
    assert cap == 4
    assert response.json() == FOLLOW_UP_RESPONSE


def test_greeting_only_conversation_never_triggers_a_summary(monkeypatch) -> None:
    seen_notes: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        messages = json.loads(request.content)["messages"]
        seen_notes.extend(
            message["content"] for message in messages if message["role"] == "system"
        )
        return _completion(json.dumps(SUMMARY))

    _configure_llm(monkeypatch, handler)
    response = client.post(
        "/chat",
        json={
            "messages": [
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": "Hello, what would you like to describe?"},
                {"role": "user", "content": "thanks"},
            ]
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["needs_more_info"] is True
    assert body["symptom_summary"] is None
    assert body["emergency"] is False
    assert all(note != chat_service_module.FOLLOWUP_LIMIT_NOTE for note in seen_notes)


def test_user_message_safety_cap_returns_fixed_reply_without_calling_llm(monkeypatch) -> None:
    def unexpected_call(request: httpx.Request) -> httpx.Response:
        raise AssertionError("The LLM must not be called past MAX_USER_MESSAGES")

    _configure_llm(monkeypatch, unexpected_call)
    cap = Settings(_env_file=None).max_user_messages
    assert cap == 12
    messages: list[dict[str, str]] = []
    for index in range(cap + 1):
        messages.append({"role": "user", "content": f"Still no symptom described {index}."})
        if index < 7:
            messages.append({"role": "assistant", "content": "Can you describe a symptom?"})

    response = client.post("/chat", json={"messages": messages})

    assert response.status_code == 200
    assert response.json() == {
        "reply": chat_service_module.MAX_USER_MESSAGES_REPLY,
        "needs_more_info": False,
        "symptom_summary": None,
        "emergency": False,
        "emergency_categories": [],
    }


def test_incomplete_summary_before_cap_reprompts_for_one_combined_question(monkeypatch) -> None:
    incomplete_summary = {
        **SUMMARY["symptom_summary"],
        "body_location": None,
        "duration": None,
        "recent_change": None,
        "bleeding_or_ulceration": None,
        "itching_or_pain": None,
        "missing_fields": [],  # False model claim must be ignored.
    }
    incomplete_payload = {
        "reply": "Thanks, that is enough for me to summarize.",
        "needs_more_info": False,
        **STRICT_METADATA,
        "symptom_summary": incomplete_summary,
    }
    seen_notes: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        messages = json.loads(request.content)["messages"]
        notes = [
            message["content"] for message in messages if message["role"] == "system"
        ]
        seen_notes.append(notes[-1])
        if len(seen_notes) == 1:
            return _completion(json.dumps(incomplete_payload))
        return _completion(json.dumps(FOLLOW_UP))

    _configure_llm(monkeypatch, handler)
    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": "There is a spot on my arm."}]},
    )

    assert response.status_code == 200
    assert len(seen_notes) == 2
    assert "body location" in seen_notes[1]
    assert "duration" in seen_notes[1]
    assert "recent change" in seen_notes[1]
    assert "bleeding or itching" in seen_notes[1]
    assert "ONE combined question" in seen_notes[1]
    assert response.json() == FOLLOW_UP_RESPONSE


def test_at_cap_with_missing_fields_uses_server_reply_template(monkeypatch) -> None:
    cap = Settings(_env_file=None).max_followup_questions
    incomplete_summary = {
        **SUMMARY["symptom_summary"],
        "duration": None,
        "bleeding_or_ulceration": None,
        "itching_or_pain": None,
        "missing_fields": [],
    }
    incomplete_payload = {
        "reply": "That is enough for me to summarize.",
        "needs_more_info": False,
        **STRICT_METADATA,
        "symptom_summary": incomplete_summary,
    }
    _configure_llm(monkeypatch, lambda request: _completion(json.dumps(incomplete_payload)))

    response = client.post(
        "/chat", json={"messages": _history_with_assistant_turns(cap)}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["needs_more_info"] is False
    assert body["emergency"] is False
    assert body["emergency_categories"] == []
    assert body["reply"] == (
        "Thanks. I could not collect everything (duration and bleeding or itching), "
        "so the result may be less reliable. Next you can add a photo of the spot, "
        "or skip this step."
    )
    assert "enough" not in body["reply"].casefold()
    assert body["symptom_summary"]["missing_fields"] == [
        "duration",
        "bleeding_or_ulceration / itching_or_pain",
    ]


def test_complete_summary_has_no_missing_fields_and_neutral_reply(monkeypatch) -> None:
    llm_payload = {
        "reply": "Thanks, that is enough for me to summarize.",
        "needs_more_info": False,
        **STRICT_METADATA,
        "symptom_summary": {**SUMMARY["symptom_summary"], "missing_fields": []},
    }
    _configure_llm(monkeypatch, lambda request: _completion(json.dumps(llm_payload)))

    response = client.post(
        "/chat",
        json={
            "messages": [
                {"role": "user", "content": "A changing spot on my forearm for two weeks."}
            ]
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["symptom_summary"]["missing_fields"] == []
    assert body["reply"] == chat_service_module.FALLBACK_SUMMARY_REPLY
    assert "enough" not in body["reply"].casefold()


def test_chestpain_inside_greeting_sequence_still_triggers_guard(monkeypatch) -> None:
    def unexpected_call(request: httpx.Request) -> httpx.Response:
        raise AssertionError("The LLM must not be called for an emergency guard phrase")

    _configure_llm(monkeypatch, unexpected_call)
    response = client.post(
        "/chat",
        json={
            "messages": [
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": "Hello, what symptom are you noticing?"},
                {"role": "user", "content": "hello"},
                {"role": "user", "content": "chestpain"},
                {"role": "user", "content": "hey"},
            ]
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["emergency"] is True
    assert body["emergency_categories"] == ["chest pain"]
    assert body["symptom_summary"]["red_flags"] == ["chest pain"]
    assert body["needs_more_info"] is False
    assert "emergency services" in body["reply"]


def test_followups_counted_only_after_first_nontrivial_user_message(monkeypatch) -> None:
    cap = Settings(_env_file=None).max_followup_questions
    seen_notes: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        messages = json.loads(request.content)["messages"]
        seen_notes.extend(
            message["content"] for message in messages if message["role"] == "system"
        )
        return _completion(json.dumps(SUMMARY))

    _configure_llm(monkeypatch, handler)
    history = [{"role": "user", "content": "hi"}]
    for index in range(cap):
        history.append({"role": "assistant", "content": f"Greeting question {index}?"})
        history.append({"role": "user", "content": "hello"})
    history.append({"role": "user", "content": "I have a spot on my arm."})
    history.extend(_history_with_assistant_turns(cap)[1:])

    response = client.post("/chat", json={"messages": history})

    assert response.status_code == 200
    assert chat_service_module._count_followups_asked(
        [chat_route.ChatMessage(**message).model_dump() for message in history]
    ) == cap
    assert chat_service_module.FOLLOWUP_LIMIT_NOTE in seen_notes

