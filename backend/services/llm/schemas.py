"""Provider-independent response schemas, strict JSON Schema derivation, and validation."""

import json
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from services.llm.contracts import ErrorCategory, ProviderError

RESPONSE_SCHEMA_NAME = "symptom_chat_response"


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
    """Derive a strict JSON Schema from an existing Pydantic model.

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
            
                non_null = [
                    part for part in variants
                    if part.get("type") != "null"
                ]
            
                nulls = len(variants) - len(non_null)
            
                if nulls == 1 and len(non_null) == 1:
                    base = non_null[0]
            
                    if base.get("type") == "object":
                        result["anyOf"] = [
                            base,
                            {"type": "null"}
                        ]
                    elif base.get("type") in {
                        "string", "boolean", "integer", "number"
                    }:
                        scalar = dict(base)
                        scalar["type"] = [base["type"], "null"]
            
                        if "enum" in scalar:
                            scalar["enum"] = [
                                *scalar["enum"], None
                            ]
            
                        result.update(scalar)
                    else:
                        result["anyOf"] = variants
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


def strict_json_schema(model: type[BaseModel]) -> dict[str, Any]:
    """Return the single strict JSON Schema derived for a response model."""
    return _strict_json_schema(model)


STRICT_RESPONSE_SCHEMA = strict_json_schema(SymptomChatResponse)


def strict_response_format(
    schema: dict[str, Any] | None = None,
    name: str = RESPONSE_SCHEMA_NAME,
) -> dict[str, Any]:
    """Return the shared OpenAI-compatible strict response_format field."""
    return {
        "type": "json_schema",
        "json_schema": {
            "name": name,
            "strict": True,
            "schema": STRICT_RESPONSE_SCHEMA if schema is None else schema,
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


def validate_structured_response(
    content: str, model: type[BaseModel], *, schema: dict[str, Any] | None = None
) -> BaseModel:
    """Validate a JSON completion against the strict schema and Pydantic model."""
    try:
        payload = json.loads(content)
        if not isinstance(payload, dict):
            raise ProviderError(ErrorCategory.MALFORMED_JSON)
        _reject_empty_keys(payload)
        _validate_schema_shape(payload, schema or strict_json_schema(model))
        return model.model_validate(payload)
    except json.JSONDecodeError as error:
        raise ProviderError(ErrorCategory.MALFORMED_JSON) from error
    except (ValueError, ValidationError) as error:
        if isinstance(error, ProviderError):
            raise
        raise ProviderError(ErrorCategory.VALIDATION_ERROR) from error
