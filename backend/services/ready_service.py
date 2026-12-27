"""Readiness checks for downstream dependencies (no FastAPI dependencies)."""

import asyncio
from typing import Any

import httpx
from pydantic import BaseModel

from settings import Settings

READY_TIMEOUT_SECONDS = 70.0


class DependencyStatus(BaseModel):
    """Safe readiness status for one downstream dependency."""

    name: str
    ok: bool


class ReadyResponse(BaseModel):
    """Response body for the readiness endpoint."""

    status: str
    dependencies: list[DependencyStatus]


def get_dependency_health_urls(settings: Settings) -> list[tuple[str, str]]:
    """Return (name, health_url) pairs for configured downstream dependencies."""
    dependencies: list[tuple[str, str]] = []

    model_service_url = (settings.model_service_url or "").strip().rstrip("/")
    if model_service_url:
        dependencies.append(("model_service", f"{model_service_url}/health"))

    return dependencies


def _is_healthy_response(response: httpx.Response) -> bool:
    """Accept only an explicit OK health response."""
    if response.status_code != 200:
        return False
    try:
        payload: Any = response.json()
    except ValueError:
        return False
    return isinstance(payload, dict) and payload.get("status") == "ok"


async def _check_dependency(
    client: httpx.AsyncClient, name: str, url: str
) -> DependencyStatus:
    try:
        response = await client.get(url)
    except httpx.HTTPError:
        return DependencyStatus(name=name, ok=False)
    return DependencyStatus(name=name, ok=_is_healthy_response(response))


async def check_ready(settings: Settings) -> ReadyResponse:
    """Check all configured dependencies in parallel within the readiness timeout."""
    dependencies = get_dependency_health_urls(settings)
    if not dependencies:
        return ReadyResponse(status="not_ready", dependencies=[])

    timeout = httpx.Timeout(READY_TIMEOUT_SECONDS)
    async with httpx.AsyncClient(timeout=timeout) as client:
        results = await asyncio.gather(
            *[_check_dependency(client, name, url) for name, url in dependencies]
        )

    checks = list(results)
    all_ok = len(checks) > 0 and all(item.ok for item in checks)
    return ReadyResponse(status="ok" if all_ok else "not_ready", dependencies=checks)
