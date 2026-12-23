"""Tests for the route → controller → service layering."""

import ast
from pathlib import Path
import sys

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from controllers import chat_controller  # noqa: E402
from main import app  # noqa: E402
from risk import engine as risk_engine  # noqa: E402
from routes import chat as chat_route  # noqa: E402
from services import chat_service  # noqa: E402
from services.llm_client import SymptomChatResponse  # noqa: E402

client = TestClient(app)
BACKEND_ROOT = Path(__file__).resolve().parents[1]
FOLLOW_UP = SymptomChatResponse(
    reply="Where is the spot located?",
    needs_more_info=True,
    emergency=False,
    emergency_categories=[],
    symptom_summary=None,
)


def _module_imports(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            names.add(node.module)
    return names


def test_routes_have_no_business_or_provider_logic() -> None:
    for name in ("chat.py", "image_screen.py", "assess.py"):
        source = (BACKEND_ROOT / "routes" / name).read_text(encoding="utf-8")
        tree = ast.parse(source)
        imports = _module_imports(BACKEND_ROOT / "routes" / name)
        # Existing Pydantic schemas from services.llm_client are reused as input/output
        # contracts, but no provider, settings, or HTTP client is imported into routes.
        assert not any(
            mod.startswith("services.llm.") or mod.startswith(("httpx", "core", "settings"))
            for mod in imports
        )
        assert "HTTPException" not in source
        assert "EMERGENCY_PHRASES" not in source
        assert "try:" not in source
        assert all(
            not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
            or not any(
                arg.arg in {"request", "response"}
                and isinstance(arg.annotation, ast.Name)
                and arg.annotation.id in {"Request", "Response"}
                for arg in node.args.args
            )
            for node in ast.walk(tree)
        )


def test_services_do_not_depend_on_fastapi_request_or_response() -> None:
    for name in ("chat_service.py", "image_screen_service.py", "assess_service.py"):
        path = BACKEND_ROOT / "services" / name
        imports = _module_imports(path)
        assert not any(mod == "fastapi" or mod.startswith("fastapi.") for mod in imports)
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.arg) and isinstance(node.annotation, ast.Name):
                assert node.annotation.id not in {"Request", "Response"}


def test_risk_engine_shares_emergency_phrases_with_chat_service() -> None:
    assert risk_engine.EMERGENCY_PHRASES is chat_service.EMERGENCY_PHRASES


def test_route_calls_controller(monkeypatch) -> None:
    calls: list[list[dict[str, str]]] = []

    async def fake_handle_chat(_request):
        calls.append(["controller"])
        return FOLLOW_UP

    monkeypatch.setattr(chat_controller, "handle_chat", fake_handle_chat)
    response = client.post(
        "/chat", json={"messages": [{"role": "user", "content": "I have a rash."}]}
    )
    assert response.status_code == 200
    assert response.json() == FOLLOW_UP.model_dump()
    assert calls == [["controller"]]


def test_controller_calls_service_and_service_calls_existing_llm_abstraction(
    monkeypatch,
) -> None:
    conversations: list[list[dict[str, str]]] = []

    async def fake_request_symptom_intake(
        conversation, *, extra_system_note=None
    ) -> SymptomChatResponse:
        conversations.append(conversation)
        return FOLLOW_UP

    monkeypatch.setattr(chat_service, "request_symptom_intake", fake_request_symptom_intake)

    response = client.post(
        "/chat", json={"messages": [{"role": "user", "content": "I have a rash."}]}
    )

    assert response.status_code == 200
    assert response.json() == FOLLOW_UP.model_dump()
    assert conversations == [
        [{"role": "user", "content": "I have a rash."}],
    ]


def test_controller_delegates_to_service(monkeypatch) -> None:
    seen: list[list[dict[str, str]]] = []

    async def fake_process_chat(messages):
        seen.append(messages)
        return FOLLOW_UP

    monkeypatch.setattr(chat_service, "process_chat", fake_process_chat)
    response = client.post(
        "/chat", json={"messages": [{"role": "user", "content": "I have a rash."}]}
    )
    assert response.status_code == 200
    assert seen == [[{"role": "user", "content": "I have a rash."}]]


def test_route_module_exposes_only_endpoint_contract() -> None:
    assert hasattr(chat_route, "ChatRequest")
    assert hasattr(chat_route, "ChatMessage")
    assert hasattr(chat_route, "chat")
