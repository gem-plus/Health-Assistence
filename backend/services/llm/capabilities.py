"""Validate that a provider supports every feature required by the strict schema."""

from typing import Any

from services.llm.contracts import ErrorCategory, ProviderCapabilities, ProviderError

SCHEMA_KEYWORDS = frozenset(
    {"response_format", "json_schema", "structured", "schema", "strict"}
)


def schema_requires_nested_object(schema: dict[str, Any]) -> bool:
    """Return True when a schema declares an object nested inside another value."""
    for prop in schema.get("properties", {}).values():
        variants = [prop, *prop.get("anyOf", [])]
        for variant in variants:
            if not isinstance(variant, dict):
                continue
            if variant.get("type") == "object" or "properties" in variant:
                return True
            items = variant.get("items")
            if isinstance(items, dict) and (
                items.get("type") == "object" or "properties" in items
            ):
                return True
    return False


def schema_requires_nullable(schema: dict[str, Any]) -> bool:
    """Return True when a schema allows null values."""
    for prop in schema.get("properties", {}).values():
        types = prop.get("type")
        if isinstance(types, list) and "null" in types:
            return True
        if any(
            isinstance(variant, dict) and variant.get("type") == "null"
            for variant in prop.get("anyOf", [])
        ):
            return True
    return False


def provider_supports_schema(
    capabilities: ProviderCapabilities, schema: dict[str, Any]
) -> bool:
    """Check capability flags against the derived strict schema (never downgrade)."""
    if not capabilities.strict_json_schema:
        return False
    if schema.get("additionalProperties") is not False:
        return False
    properties = schema.get("properties")
    if not isinstance(properties, dict):
        return False
    if not capabilities.required_fields:
        return False
    if set(schema.get("required", [])) != set(properties):
        return False
    if not capabilities.additional_properties_false:
        return False
    if schema_requires_nullable(schema) and not capabilities.nullable_fields:
        return False
    if schema_requires_nested_object(schema) and not capabilities.nested_objects:
        return False

    # Nested objects must obey the same strict rules.
    for prop in properties.values():
        for variant in [prop, *prop.get("anyOf", [])]:
            if isinstance(variant, dict) and variant.get("type") == "object":
                if not provider_supports_schema(capabilities, variant):
                    return False
    return True


def requires_strict_capability(capabilities: ProviderCapabilities) -> bool:
    """Whether the provider declares strict JSON Schema capability."""
    return capabilities.strict_json_schema


def schema_error_category(payload: object) -> ErrorCategory | None:
    """Detect a provider rejection of the strict schema from error keywords."""
    if not isinstance(payload, dict) or not isinstance(payload.get("error"), dict):
        return None
    code = payload["error"].get("code")
    if isinstance(code, str) and any(
        token in code.casefold()
        for token in ("schema", "response_format", "structured", "no_endpoints")
    ):
        return ErrorCategory.UNSUPPORTED_SCHEMA
    message = payload["error"].get("message")
    if isinstance(message, str) and any(
        token in message.casefold() for token in SCHEMA_KEYWORDS
    ):
        return ErrorCategory.UNSUPPORTED_SCHEMA
    return None
