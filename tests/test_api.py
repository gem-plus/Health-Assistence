"""Smoke tests for the initial API contract."""

from pathlib import Path
import sys

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from main import app  # noqa: E402

client = TestClient(app)


def test_health_check_returns_ok() -> None:
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_unimplemented_routes_return_501() -> None:
    for path in ("/chat", "/image-screen", "/assess"):
        response = client.post(path)

        assert response.status_code == 501
