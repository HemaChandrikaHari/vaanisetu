import base64
import binascii
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from app.sarvam_http import post_sarvam
from app.firebase_auth import require_firebase_user
from pydantic import BaseModel, Field

from app.config import settings

router = APIRouter(prefix="/api/speech", tags=["speech"])
SARVAM_TTS_URL = "https://api.sarvam.ai/text-to-speech"
TTS_LANGUAGE_CODES = {
    "bn-IN", "en-IN", "gu-IN", "hi-IN", "kn-IN", "ml-IN",
    "mr-IN", "od-IN", "pa-IN", "ta-IN", "te-IN",
}


def _wav_sample_rate(audio: bytes) -> int | None:
    """Read the declared RIFF/WAVE sample rate without decoding or copying audio."""
    if len(audio) < 12 or audio[:4] != b"RIFF" or audio[8:12] != b"WAVE":
        return None
    end = 8 + int.from_bytes(audio[4:8], "little")
    if end < 12 or end > len(audio):
        return None
    offset = 12
    while offset + 8 <= end:
        size = int.from_bytes(audio[offset + 4:offset + 8], "little")
        start = offset + 8
        next_offset = start + size + (size & 1)
        if next_offset > end:
            return None
        if audio[offset:offset + 4] == b"fmt ":
            if size < 16:
                return None
            return int.from_bytes(audio[start + 4:start + 8], "little") or None
        offset = next_offset
    return None


class SpeechSynthesisRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2500)
    language_code: str
    # The room uses 16 kHz to fit longer speech in the existing peer frame.
    # All other callers retain the provider default by omitting this field.
    speech_sample_rate: Literal[16000] | None = None


@router.post("/synthesize")
async def synthesize_speech(request: Request, payload: SpeechSynthesisRequest, current_user: dict = Depends(require_firebase_user)):
    if payload.language_code not in TTS_LANGUAGE_CODES:
        raise HTTPException(
            status_code=400,
            detail="Sarvam Bulbul currently supports Hindi, English, Bengali, Gujarati, Kannada, Malayalam, Marathi, Odia, Punjabi, Tamil and Telugu for speech generation.",
        )
    if settings.app_mode != "live":
        raise HTTPException(status_code=409, detail="Speech generation is disabled in demo mode. Configure live mode and a Sarvam API key.")
    if not settings.sarvam_api_key:
        raise HTTPException(status_code=503, detail="Sarvam API key is missing. Add SARVAM_API_KEY to backend/.env.")

    headers = {"api-subscription-key": settings.sarvam_api_key}
    body = {
        "text": payload.text,
        "target_language_code": payload.language_code,
        "language_code": payload.language_code,
        "model": "bulbul:v4-flash",
        "speaker": "simran_en_customer",
        "output_audio_codec": "wav",
    }
    # The public REST contract uses language_code; target_language_code is ignored
    # by REST TTS but is harmless for clients sharing a streaming configuration.
    body.pop("target_language_code", None)
    if payload.speech_sample_rate is not None:
        body["speech_sample_rate"] = payload.speech_sample_rate

    try:
        response = await post_sarvam(
            request, "synthesis", SARVAM_TTS_URL, headers=headers, json=body,
            timeout=httpx.Timeout(60.0, connect=15.0),
        )
        if response.is_error:
            raise HTTPException(status_code=502, detail=f"Speech synthesis provider returned HTTP {response.status_code}.")
        result = response.json()
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="Speech generation timed out. Please try again.")
    except httpx.RequestError:
        raise HTTPException(status_code=502, detail="Could not reach the speech generation provider.")
    except ValueError:
        raise HTTPException(status_code=502, detail="Speech generation provider returned an invalid response.")

    audios = result.get("audios")
    if not isinstance(audios, list) or not audios or not isinstance(audios[0], str):
        raise HTTPException(status_code=502, detail="Speech provider did not return audio.")
    try:
        audio_bytes = base64.b64decode(audios[0], validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=502, detail="Speech provider returned invalid audio data.")
    if payload.speech_sample_rate is not None and _wav_sample_rate(audio_bytes) != payload.speech_sample_rate:
        raise HTTPException(status_code=502, detail="Speech provider did not return the requested WAV sample rate.")
    return Response(
        content=audio_bytes,
        media_type="audio/wav",
        headers={"Cache-Control": "no-store"},
    )
