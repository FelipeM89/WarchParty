"""
Sincronización de reproducción para el Modo 2 (YouTube / HTML5 MP4).
Solo el anfitrión puede modificar el estado de reproducción de la sala.
"""
from __future__ import annotations

from typing import Optional
from backend.providers import detect_video_source
from backend.rooms import Room, utc_now_iso


VALID_SYNC_ACTIONS = ("load", "play", "pause", "seek", "rate")


def apply_sync_event(room: Room, payload: dict) -> tuple[Optional[dict], Optional[str]]:
    if not isinstance(payload, dict):
        return None, "Payload de sincronización inválido."

    action = str(payload.get("action", "")).strip().lower()
    if action not in VALID_SYNC_ACTIONS:
        return None, "Acción de sincronización no soportada."

    if action == "load":
        source_url = str(payload.get("source_url", "")).strip()
        detected = detect_video_source(source_url)
        if not detected.get("supported"):
            return None, detected.get("reason") or "Fuente no compatible con reproducción sincronizada."

        room.mode = "sync"
        room.sync_state = {
            "provider": detected["provider"],
            "source_url": detected["source_url"],
            "video_id": detected.get("video_id", ""),
            "playing": False,
            "current_time": 0.0,
            "playback_rate": 1.0,
            "updated_at": utc_now_iso(),
        }
        return {"action": "load", "sync_state": dict(room.sync_state)}, None

    if not room.sync_state.get("provider"):
        return None, "Primero carga un video compatible en el reproductor sincronizado."

    try:
        current_time = float(payload.get("current_time", room.sync_state.get("current_time", 0.0)))
    except (TypeError, ValueError):
        current_time = float(room.sync_state.get("current_time", 0.0))
    current_time = max(0.0, min(current_time, 86400.0))

    try:
        rate = float(payload.get("playback_rate", room.sync_state.get("playback_rate", 1.0)))
    except (TypeError, ValueError):
        rate = 1.0
    rate = max(0.25, min(rate, 2.0))

    if action == "play":
        room.sync_state["playing"] = True
    elif action == "pause":
        room.sync_state["playing"] = False

    room.sync_state["current_time"] = round(current_time, 3)
    room.sync_state["playback_rate"] = round(rate, 2)
    room.sync_state["updated_at"] = utc_now_iso()
    room.mode = "sync"

    return {"action": action, "sync_state": dict(room.sync_state)}, None
