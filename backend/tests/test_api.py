"""Unit and integration tests for the API contract."""

from pathlib import Path
import sys

import httpx
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from main import app  # noqa: E402
from services import image_screen_service  # noqa: E402

client = TestClient(app)
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"test image content"
PROBABILITIES = {
    "akiec": 0.02,
    "bcc": 0.03,
    "bkl": 0.05,
    "df": 0.01,
    "mel": 0.72,
    "nv": 0.15,
    "vasc": 0.02,
}


def test_health_check_returns_ok() -> None:
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_parse_model_response_selects_top_class() -> None:
    result = image_screen_service.parse_model_response({"probabilities": PROBABILITIES})

    assert result.top_class == "mel"
    assert result.probabilities == PROBABILITIES


def test_image_screen_forwards_valid_upload_to_mock_service(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url == "https://model.example/predict"
        assert request.headers["Authorization"] == "Bearer test-key"
        assert b'name="file"' in request.content
        return httpx.Response(200, json={"probabilities": PROBABILITIES})

    original_client = httpx.AsyncClient
    monkeypatch.setenv("MODEL_SERVICE_URL", "https://model.example/")
    monkeypatch.setenv("MODEL_SERVICE_API_KEY", "test-key")
    monkeypatch.setattr(
        image_screen_service,
        "create_model_service_client",
        lambda timeout: original_client(transport=httpx.MockTransport(handler), timeout=timeout),
    )

    response = client.post(
        "/image-screen",
        files={"file": ("lesion.png", PNG_BYTES, "image/png")},
    )

    assert response.status_code == 200
    assert response.json() == {"probabilities": PROBABILITIES, "top_class": "mel"}


def test_image_screen_rejects_unsupported_or_oversized_uploads() -> None:
    unsupported = client.post(
        "/image-screen",
        files={"file": ("notes.txt", b"not an image", "text/plain")},
    )
    oversized = client.post(
        "/image-screen",
        files={
            "file": (
                "large.png",
                PNG_BYTES + b"x" * image_screen_service.MAX_IMAGE_SIZE_BYTES,
                "image/png",
            )
        },
    )

    assert unsupported.status_code == 415
    assert oversized.status_code == 413


def test_image_screen_retries_503_then_returns_safe_502(monkeypatch) -> None:
    request_count = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal request_count
        request_count += 1
        return httpx.Response(503)

    original_client = httpx.AsyncClient
    monkeypatch.setenv("MODEL_SERVICE_URL", "https://model.example")
    monkeypatch.setenv("MODEL_SERVICE_API_KEY", "test-key")
    monkeypatch.setattr(
        image_screen_service,
        "create_model_service_client",
        lambda timeout: original_client(transport=httpx.MockTransport(handler), timeout=timeout),
    )

    response = client.post(
        "/image-screen",
        files={"file": ("lesion.png", PNG_BYTES, "image/png")},
    )

    assert request_count == 2
    assert response.status_code == 502
    assert response.json() == {
        "success": False,
        "error": {
            "code": "LLM_PROVIDER_ERROR",
            "message": "The model service is temporarily unavailable. Please try again shortly.",
            "details": None,
        },
    }


def test_image_screen_retries_timeout_then_returns_safe_502(monkeypatch) -> None:
    request_count = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal request_count
        request_count += 1
        raise httpx.ReadTimeout("Model service timed out.", request=request)

    original_client = httpx.AsyncClient
    monkeypatch.setenv("MODEL_SERVICE_URL", "https://model.example")
    monkeypatch.setenv("MODEL_SERVICE_API_KEY", "test-key")
    monkeypatch.setattr(
        image_screen_service,
        "create_model_service_client",
        lambda timeout: original_client(transport=httpx.MockTransport(handler), timeout=timeout),
    )

    response = client.post(
        "/image-screen",
        files={"file": ("lesion.png", PNG_BYTES, "image/png")},
    )

    assert request_count == 2
    assert response.status_code == 504
    assert response.json() == {
        "success": False,
        "error": {
            "code": "SERVICE_TIMEOUT",
            "message": "The model service timed out. Please try again shortly.",
            "details": None,
        },
    }

def test_ready_returns_200_when_dependency_health_is_ok(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url == "https://model.example/health"
        return httpx.Response(200, json={"status": "ok"})

    original_client = httpx.AsyncClient
    monkeypatch.setenv("MODEL_SERVICE_URL", "https://model.example/")
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda timeout: original_client(transport=httpx.MockTransport(handler), timeout=timeout),
    )

    response = client.get("/ready")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "dependencies": [{"name": "model_service", "ok": True}],
    }


def test_ready_returns_503_when_dependency_health_is_not_ok(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"status": "error"})

    original_client = httpx.AsyncClient
    monkeypatch.setenv("MODEL_SERVICE_URL", "https://model.example")
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda timeout: original_client(transport=httpx.MockTransport(handler), timeout=timeout),
    )

    response = client.get("/ready")

    assert response.status_code == 503
    assert response.json()["success"] is False
    assert response.json()["error"]["code"] == "SERVICE_UNAVAILABLE"


def test_ready_returns_503_when_dependency_health_times_out(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    original_client = httpx.AsyncClient
    monkeypatch.setenv("MODEL_SERVICE_URL", "https://model.example")
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda timeout: original_client(transport=httpx.MockTransport(handler), timeout=timeout),
    )

    response = client.get("/ready")

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "SERVICE_UNAVAILABLE"


def test_ready_returns_503_when_model_service_url_missing(monkeypatch) -> None:
    monkeypatch.delenv("MODEL_SERVICE_URL", raising=False)

    response = client.get("/ready")

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "SERVICE_UNAVAILABLE"
