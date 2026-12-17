"""Summarise a Groq rejection without retaining request or response text."""

import json
import re

ERROR_FIELD = re.compile(r"[a-z][a-z0-9_.-]{0,63}", re.I)
QUOTA_FIELDS = (
    "retry-after", "x-ratelimit-limit-requests", "x-ratelimit-remaining-requests", "x-ratelimit-reset-requests",
    "x-ratelimit-limit-tokens", "x-ratelimit-remaining-tokens", "x-ratelimit-reset-tokens",
)
QUOTA_VALUE = re.compile(r"[0-9dhms.]{1,24}")


def failed_generation(error):
    body = error.body if isinstance(error.body, dict) else {}
    body = body.get("error", body)
    generated = body.get("failed_generation") if isinstance(body, dict) else None
    return generated if isinstance(generated, str) else None


def provider_error(error):
    body = error.body if isinstance(error.body, dict) else {}
    body = body.get("error", body)
    details = {"status": error.status_code}
    if isinstance(body, dict):
        for name in ("code", "type", "param"):
            value = body.get(name)
            if isinstance(value, str) and ERROR_FIELD.fullmatch(value) and not value.casefold().startswith(("gsk_", "sk-")):
                details[name] = value
        message = body.get("message")
        if isinstance(message, str):
            text = message.casefold()
            details["mentioned_fields"] = [
                field for field in ("response_format", "json_schema", "reasoning_effort", "max_completion_tokens",
                                    "additionalproperties", "required", "enum", "minitems", "maxitems",
                                    "minimum", "maximum", "maxlength", "minlength", "$ref", "$defs")
                if re.search(r"(?<!\w)" + re.escape(field) + r"(?!\w)", text)
            ]
        generated = failed_generation(error)
        if generated is not None:
            try:
                parsed = json.loads(generated)
            except ValueError:
                details["failed_generation_kind"] = "unparseable"
            else:
                details["failed_generation_kind"] = "object" if isinstance(parsed, dict) else "non_object"
    if error.status_code == 429:
        details["quota"] = {
            name: value for name in QUOTA_FIELDS
            if (value := error.response.headers.get(name)) and QUOTA_VALUE.fullmatch(value)
        }
    return details
