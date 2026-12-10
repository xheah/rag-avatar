"""Server-owned language and photorealistic avatar settings."""

import os
from dataclasses import dataclass
from typing import Literal

from src.config import CARTESIA_VOICE_ID

Language = Literal["en", "zh"]
AvatarId = Literal["daniel", "mei"]
DEFAULT_AVATAR: AvatarId = "daniel"
SIMLI_DEFAULT_FACE = "03ce3ee8-db97-4150-a333-8f643d48fee9"
DEFAULT_MANDARIN_VOICE = "c59c247b-6aa9-4ab6-91f9-9eabea7dc69e"  # Cartesia Tao
MEI_MANDARIN_VOICE = "6eb8965c-e295-47bd-a9e4-3eeebb3abcff"  # Cartesia Jing


@dataclass(frozen=True)
class Avatar:
    label: str
    face_id: str
    english_voice: str
    mandarin_voice: str


def video_avatars() -> dict[AvatarId, Avatar]:
    mandarin_voice = os.getenv("CARTESIA_MANDARIN_VOICE_ID") or DEFAULT_MANDARIN_VOICE
    default_face = os.getenv("SIMLI_FACE_ID") or SIMLI_DEFAULT_FACE
    default_label = "Daniel" if default_face == SIMLI_DEFAULT_FACE else "Custom"
    return {
        "daniel": Avatar(
            os.getenv("SIMLI_AVATAR_NAME") or default_label,
            default_face,
            os.getenv("SIMLI_VOICE_ID") or CARTESIA_VOICE_ID,
            os.getenv("SIMLI_MANDARIN_VOICE_ID") or mandarin_voice,
        ),
        "mei": Avatar(
            "Mei",
            os.getenv("SIMLI_MEI_FACE_ID") or "084479bf-de7c-4df0-8d9c-5484193ecd27",
            os.getenv("SIMLI_MEI_VOICE_ID") or "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4",
            os.getenv("SIMLI_MEI_MANDARIN_VOICE_ID") or MEI_MANDARIN_VOICE,
        ),
    }


def voice_for(language: Language, avatar: AvatarId | None) -> str:
    if avatar:
        profile = video_avatars()[avatar]
        return profile.mandarin_voice if language == "zh" else profile.english_voice
    if language == "zh":
        return os.getenv("CARTESIA_MANDARIN_VOICE_ID") or DEFAULT_MANDARIN_VOICE
    return CARTESIA_VOICE_ID


def prose_language(language: Language) -> str:
    name = "natural simplified Mandarin Chinese" if language == "zh" else "English"
    return (f"\nWrite learner-facing prose in {name}. Keep IDs, field names, "
            "and verbatim evidence or playbook quotations exactly as supplied.")
