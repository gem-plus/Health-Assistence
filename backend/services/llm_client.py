"""Client for the external symptom-intake LLM service."""

import asyncio
import json
import logging
from pathlib import Path
from time import perf_counter
from typing import Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from settings import get_settings

logger = logging.getLogger(__name__)

PROMPT_PATH = Path(__file__).resolve().parents[2] / "prompts" / "symptom_parser.md"
GENERIC_UPSTREAM_MESSAGE = (
    "The symptom-intake service is temporarily unavailable. Please try again shortly."
)
RESPONSE_SCHEMA_NAME = "symptom_chat_response"
BAD_FINISH_REASONS = frozenset({"length", "content_filter"})


class SymptomSummary(BaseModel):
    """Structured, non-diagnostic symptom information from the LLM."""

    model_config = ConfigDict(extra="forbid", strict=True)

    primary_symptoms: list[str]
    body_location: str | None
    duration: str | None
    onset: Literal["sudden", "gradual"] | None
    severity: Literal["mild", "moderate", "severe"] | None
    recent_change: bool | None
    bleeding_or_ulceration: bool | None
    itching_or_pain: bool | None
    red_flags: list[str]
    concerns: list[str] = Field(default_factory=list)
    missing_fields: list[str] = Field(default_factory=list)


class SymptomChatResponse(BaseModel):
    """Validated JSON response returned by the external LLM and /chat route."""

    model_config = ConfigDict(extra="forbid", strict=True)

    reply: str = Field(min_length=1, max_length=2000)
    needs_more_info: bool
    symptom_summary: SymptomSummary | None
    emergency: bool = False
    emergency_categories: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_summary_state(self) -> "SymptomChatResponse":
        """Keep the summary absent during follow-up questions.

        A null summary with needs_more_info=false is allowed only for the
        server-generated user-message safety fallback; the /chat route never
        accepts a completed summary from the LLM without a summary object.
        """
        if self.needs_more_info and self.symptom_summary is not None:
            raise ValueError("symptom_summary must be null while more information is needed")
        return self


def _strict_json_schema(model: type[BaseModel]) -> dict[str, Any]:
    """Derive an OpenRouter strict JSON Schema from an existing Pydantic model.

    Inlines $defs, marks every object property as required with
    additionalProperties=false, and normalizes nullable scalar types so the
    schema is accepted by strict providers. No fields, types, enums, or nested
    structures are invented or changed.
    """
    raw = model.model_json_schema()
    defs: dict[str, Any] = raw.get("$defs", {})

    def _normalize(node: dict[str, Any]) -> dict[str, Any]:
        if "$ref" in node:
            ref = node["$ref"]
            if not ref.startswith("#/$defs/"):
                raise ValueError(f"Unsupported JSON Schema reference: {ref}")
            target = defs.get(ref.removeprefix("#/$defs/"))
            if not isinstance(target, dict):
                raise ValueError(f"Missing JSON Schema definition: {ref}")
            merged = _normalize(target)
            for key, value in node.items():
                if key != "$ref":
                    merged.setdefault(key, value)
            return merged

        result: dict[str, Any] = {}
        for key, value in node.items():
            # Length bounds stay enforced by Pydantic; some strict providers
            # reject or ignore them, so keep the wire schema minimal.
            if key in ("$defs", "title", "default", "minLength", "maxLength"):
                continue
            if key == "anyOf" and isinstance(value, list):
                variants = [_normalize(part) for part in value]
                non_null = [part for part in variants if part.get("type") != "null"]
                nulls = len(variants) - len(non_null)
                base_type = non_null[0].get("type") if len(non_null) == 1 else None
                if nulls == 1 and isinstance(base_type, str) and base_type in {
                    "string",
                    "boolean",
                    "integer",
                    "number",
                }:
                    scalar = dict(non_null[0])
                    scalar["type"] = [base_type, "null"]
                    if "enum" in scalar:
                        scalar["enum"] = [*scalar["enum"], None]
                    result.update(scalar)
                else:
                    result["anyOf"] = variants
                continue
            if key == "properties" and isinstance(value, dict):
                result[key] = {name: _normalize(prop) for name, prop in value.items()}
                continue
            if key == "items" and isinstance(value, dict):
                result[key] = _normalize(value)
                continue
            result[key] = value

        if result.get("type") == "object" and isinstance(result.get("properties"), dict):
            result["required"] = list(result["properties"].keys())
            result["additionalProperties"] = False
        return result

    schema = _normalize(raw)
    schema.pop("$defs", None)
    return schema


STRICT_RESPONSE_SCHEMA = _strict_json_schema(SymptomChatResponse)


def strict_response_format() -> dict[str, Any]:
    """Return the OpenRouter strict JSON Schema response_format body field."""
    return {
        "type": "json_schema",
        "json_schema": {
            "name": RESPONSE_SCHEMA_NAME,
            "strict": True,
            "schema": STRICT_RESPONSE_SCHEMA,
        },
    }


def _reject_empty_keys(value: object) -> None:
    """Reject empty-string keys anywhere in a decoded JSON payload."""
    if isinstance(value, dict):
        for key, child in value.items():
            if key == "":
                raise ValueError("JSON object contains an empty key")
            _reject_empty_keys(child)
    elif isinstance(value, list):
        for child in value:
            _reject_empty_keys(child)


def _validate_schema_shape(value: object, schema: dict[str, Any], path: str = "$") -> None:
    """Check required keys, allowed keys, types, enums, and items against the schema."""
    if "anyOf" in schema:
        for variant in schema["anyOf"]:
            try:
                _validate_schema_shape(value, variant, path)
                return
            except ValueError:
                continue
        raise ValueError(f"Value at {path} matches no allowed schema type")

    allowed_types = schema.get("type")
    types = [allowed_types] if isinstance(allowed_types, str) else list(allowed_types or [])
    if types:
        is_bool = isinstance(value, bool)
        type_ok = any(
            (
                (expected == "object" and isinstance(value, dict))
                or (expected == "array" and isinstance(value, list))
                or (expected == "string" and isinstance(value, str))
                or (expected == "boolean" and is_bool)
                or (expected == "integer" and isinstance(value, int) and not is_bool)
                or (
                    expected == "number"
                    and isinstance(value, (int, float))
                    and not is_bool
                )
                or (expected == "null" and value is None)
            )
            for expected in types
        )
        if not type_ok:
            raise ValueError(f"Unexpected type at {path}")

    if "enum" in schema and value not in schema["enum"]:
        raise ValueError(f"Unexpected enum value at {path}")

    if isinstance(value, dict):
        properties = schema.get("properties", {})
        if schema.get("additionalProperties") is False and not value.keys() <= properties.keys():
            raise ValueError(f"Unexpected property at {path}")
        missing = set(schema.get("required", [])) - value.keys()
        if missing:
            raise ValueError(f"Missing required property at {path}")
        for key, child in value.items():
            if key in properties:
                _validate_schema_shape(child, properties[key], f"{path}.{key}")
    elif isinstance(value, list) and isinstance(schema.get("items"), dict):
        for index, child in enumerate(value):
            _validate_schema_shape(child, schema["items"], f"{path}[{index}]")


class LLMServiceError(Exception):
    """Safe error boundary for failures from the external LLM service."""


def parse_structured_response(content: str) -> SymptomChatResponse:
    """Parse and validate a strict structured completion without exposing private text."""
    try:
        payload = json.loads(content)
        if not isinstance(payload, dict):
            raise ValueError("LLM response JSON is not an object")
        _reject_empty_keys(payload)
        _validate_schema_shape(payload, STRICT_RESPONSE_SCHEMA)
        return SymptomChatResponse.model_validate(payload)
    except (json.JSONDecodeError, ValueError, ValidationError) as error:
        raise LLMServiceError from error


def create_llm_client(timeout: httpx.Timeout) -> httpx.AsyncClient:
    """Create the asynchronous client used for LLM requests."""
    return httpx.AsyncClient(timeout=timeout)


def _system_prompt() -> str:
    """Load the versioned system prompt without incorporating user input."""
    return PROMPT_PATH.read_text(encoding="utf-8")


def _response_content(payload: object) -> tuple[str, str | None]:
    """Extract the first completion's JSON content and reporting model ID."""
    if not isinstance(payload, dict):
        raise ValueError("LLM response is not an object")
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ValueError("LLM response has no choices")
    choice = choices[0]
    message = choice.get("message")
    if not isinstance(message, dict):
        raise ValueError("LLM response has no message")
    finish_reason = choice.get("finish_reason")
    if finish_reason in BAD_FINISH_REASONS:
        raise ValueError("LLM response was incomplete or filtered")
    if message.get("refusal"):
        raise ValueError("LLM response is a refusal")
    content = message.get("content")
    if not isinstance(content, str) or not content.strip():
        raise ValueError("LLM response content is empty")
    model = payload.get("model")
    return content, model if isinstance(model, str) else None


def _error_code(response: httpx.Response) -> str | int | None:
    """Return only the upstream error code for safe server-side diagnostics."""
    try:
        body = response.json()
    except ValueError:
        return None
    if isinstance(body, dict) and isinstance(body.get("error"), dict):
        code = body["error"].get("code")
        if isinstance(code, (str, int)):
            return code
    return None


async def _post_completion(
    client: httpx.AsyncClient,
    endpoint: str,
    headers: dict[str, str],
    body: dict[str, object],
) -> str:
    """Post one completion request and return its content without logging private text."""
    started_at = perf_counter()
    status_code: int | None = None
    model: str | None = None
    try:
        response = await client.post(endpoint, headers=headers, json=body)
        status_code = response.status_code
        response.raise_for_status()
        content, model = _response_content(response.json())
        return content
    except httpx.HTTPStatusError as error:
        logger.error(
            "OpenRouter HTTP error: status=%s error_code=%s",
            error.response.status_code,
            _error_code(error.response),
        )
        raise LLMServiceError from error
    except (httpx.HTTPError, ValueError) as error:
        raise LLMServiceError from error
    finally:
        latency_ms = round((perf_counter() - started_at) * 1000)
        logger.info(
            "llm_completion status=%s latency_ms=%s model=%s",
            status_code,
            latency_ms,
            model,
        )


def _build_request_body(messages: list[dict[str, str]], model: str) -> dict[str, object]:
    """Build the OpenRouter strict structured-outputs completion body."""
    return {
        "messages": messages,
        "model": model,
        "temperature": 0.2,
        "max_tokens": 600,
        # Route only to endpoints that support every requested parameter, so
        # strict JSON Schema is enforced rather than silently ignored.
        "provider": {"require_parameters": True},
        "response_format": strict_response_format(),
    }


async def _request_model(
    client: httpx.AsyncClient,
    endpoint: str,
    headers: dict[str, str],
    messages: list[dict[str, str]],
    model: str,
) -> SymptomChatResponse:
    body = _build_request_body(messages, model)
    content = await _post_completion(client, endpoint, headers, body)
    return parse_structured_response(content)


def _log_attempt_failure(model: str, attempt: int, error: LLMServiceError) -> None:
    cause = error.__cause__ or error
    status_code = (
        cause.response.status_code if isinstance(cause, httpx.HTTPStatusError) else None
    )
    logger.error(
        "llm_attempt_failed model=%s attempt=%s error_type=%s status=%s",
        model,
        attempt,
        type(cause).__name__,
        status_code,
    )


async def request_symptom_intake(
    conversation: list[dict[str, str]],
    extra_system_note: str | None = None,
) -> SymptomChatResponse:
    """Request and validate structured symptom intake from the external LLM."""
    settings = get_settings()
    if not settings.llm_api_key or not settings.llm_model_list:
        logger.error("LLM request unavailable: API key or model configuration is missing")
        raise LLMServiceError

    endpoint = f"{settings.llm_base_url.rstrip('/')}/chat/completions"
    headers = {"Authorization": f"Bearer {settings.llm_api_key}"}
    messages: list[dict[str, str]] = [
        {"role": "system", "content": _system_prompt()},
    ]
    if extra_system_note:
        messages.append({"role": "system", "content": extra_system_note})
    messages.extend(conversation)

    async with create_llm_client(httpx.Timeout(30.0)) as client:
        for model_index, model in enumerate(settings.llm_model_list[:2]):
            attempts = 2 if model_index == 0 else 1
            for attempt in range(1, attempts + 1):
                if model_index == 0 and attempt == 2:
                    await asyncio.sleep(5)
                try:
                    return await _request_model(
                        client,
                        endpoint,
                        headers,
                        messages,
                        model,
                    )
                except LLMServiceError as error:
                    _log_attempt_failure(model, attempt, error)

    raise LLMServiceError
