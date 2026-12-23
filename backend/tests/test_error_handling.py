"""Tests for centralized error handling, error contract stability, and privacy."""

import logging
from pathlib import Path
import sys

from fastapi import HTTPException
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from controllers import chat_controller  # noqa: E402
from core.exceptions import (  # noqa: E402
    AppException,
    LLMServiceException,
    ServiceTimeoutException,
    ServiceUnavailableException,
    ValidationException,
)
from main import app  # noqa: E402
from services import image_screen_service  # noqa: E402
from settings import Settings  # noqa: E402

client = TestClient(app)


def assert_error_contract(response, status_code: int, code: str) -> dict:
    """Assert the exact outer error structure shared by every handler."""
    assert response.status_code == status_code
    body = response.json()
    assert set(body) == {"success", "error"}
    assert body["success"] is False
    assert set(body["error"]) == {"code", "message", "details"}
    assert body["error"]["code"] == code
    assert isinstance(body["error"]["message"], str) and body["error"]["message"]
    assert body["error"]["details"] is None or isinstance(
        body["error"]["details"], (dict, list)
    )
    return body


def test_app_exception_returns_standardized_error(monkeypatch) -> None:
    def boom(_request):
        raise ServiceUnavailableException("Image screening is not configured yet.")

    monkeypatch.setattr(chat_controller, "handle_chat", boom)
    response = client.post(
        "/chat", json={"messages": [{"role": "user", "content": "I have a rash."}]}
    )
    body = assert_error_contract(response, 503, "SERVICE_UNAVAILABLE")
    assert body["error"]["message"] == "Image screening is not configured yet."


def test_llm_and_timeout_app_exceptions_return_correct_status_and_codes(monkeypatch) -> None:
    def llm_boom(_request):
        raise LLMServiceException()

    monkeypatch.setattr(chat_controller, "handle_chat", llm_boom)
    assert_error_contract(
        client.post("/chat", json={"messages": [{"role": "user", "content": "itch"}]}),
        502,
        "LLM_PROVIDER_ERROR",
    )

    def timeout_boom(_request):
        raise ServiceTimeoutException()

    monkeypatch.setattr(chat_controller, "handle_chat", timeout_boom)
    assert_error_contract(
        client.post("/chat", json={"messages": [{"role": "user", "content": "itch"}]}),
        504,
        "SERVICE_TIMEOUT",
    )


def test_request_validation_error_returns_safe_field_details_without_values() -> None:
    secret_symptom = "secret symptom on my left forearm"
    response = client.post(
        "/chat",
        json={"messages": [{"role": "user", "content": secret_symptom}] * 21},
    )
    body = assert_error_contract(response, 422, "VALIDATION_ERROR")
    assert body["error"]["message"] == "Please check the submitted information."
    fields = body["error"]["details"]["fields"]
    assert fields[0] == {"field": "messages", "issue": "Value is too long."}
    assert secret_symptom not in response.text
    assert "string_too_long" not in response.text


def test_http_exceptions_return_standardized_errors(monkeypatch) -> None:
    assert_error_contract(client.get("/does-not-exist"), 404, "NOT_FOUND")
    assert_error_contract(client.post("/health"), 405, "BAD_REQUEST")

    def http_error(_request):
        raise HTTPException(status_code=429, detail="internal rate-limit provider detail")

    monkeypatch.setattr(chat_controller, "handle_chat", http_error)
    response = client.post(
        "/chat", json={"messages": [{"role": "user", "content": "itch"}]}
    )
    body = assert_error_contract(response, 429, "RATE_LIMITED")
    assert "internal rate-limit provider detail" not in response.text
    assert body["error"]["message"] == "Too many requests. Please try again shortly."


def test_unexpected_exception_returns_safe_500_and_logs_only_metadata(
    monkeypatch, caplog
) -> None:
    caplog.set_level(logging.INFO)
    secret = "PRIVATE_SYMPTOM_TEXT_AND_sk-SECRET-KEY"

    def unexpected(_request):
        raise RuntimeError(f"raw failure with {secret}")

    monkeypatch.setattr(chat_controller, "handle_chat", unexpected)
    safe_client = TestClient(app, raise_server_exceptions=False)
    response = safe_client.post(
        "/chat", json={"messages": [{"role": "user", "content": secret}]}
    )

    body = assert_error_contract(response, 500, "INTERNAL_SERVER_ERROR")
    assert body["error"]["message"] == "An unexpected error occurred. Please try again shortly."
    assert secret not in response.text
    assert secret not in caplog.text
    assert "RuntimeError" not in response.text
    assert "status_code=500" in caplog.text
    assert "path=/chat" in caplog.text


def test_upload_and_config_errors_use_the_same_contract(monkeypatch) -> None:
    unsupported = client.post(
        "/image-screen", files={"file": ("notes.txt", b"not an image", "text/plain")}
    )
    assert_error_contract(unsupported, 415, "UNSUPPORTED_MEDIA_TYPE")

    oversized = client.post(
        "/image-screen",
        files={"file": ("large.png", b"\x89PNG\r\n\x1a\n" + b"x" * (5 * 1024 * 1024), "image/png")},
    )
    assert_error_contract(oversized, 413, "BAD_REQUEST")

    bad_signature = client.post(
        "/image-screen", files={"file": ("fake.png", b"not a png", "image/png")}
    )
    assert_error_contract(bad_signature, 422, "VALIDATION_ERROR")

    monkeypatch.delenv("MODEL_SERVICE_URL", raising=False)
    monkeypatch.delenv("MODEL_SERVICE_API_KEY", raising=False)
    monkeypatch.setattr(
        image_screen_service, "get_settings", lambda: Settings(_env_file=None)
    )
    unconfigured = client.post(
        "/image-screen",
        files={"file": ("lesion.png", b"\x89PNG\r\n\x1a\ncontent", "image/png")},
    )
    assert_error_contract(unconfigured, 503, "SERVICE_UNAVAILABLE")


def test_validation_exception_is_an_app_exception() -> None:
    exc = ValidationException("The last message must be from the user.")
    assert isinstance(exc, AppException)
    assert (exc.status_code, exc.code) == (422, "VALIDATION_ERROR")


def test_successful_response_contracts_are_unchanged() -> None:
    assert client.get("/health").json() == {"status": "ok"}

    assessment = client.post(
        "/assess",
        json={
            "image_probabilities": {
                "akiec": 0.02,
                "bcc": 0.03,
                "bkl": 0.05,
                "df": 0.01,
                "mel": 0.72,
                "nv": 0.15,
                "vasc": 0.02,
            }
        },
    )
    assert assessment.status_code == 200
    assert "success" not in assessment.json()
    assert assessment.json()["risk_level"] == "high"
