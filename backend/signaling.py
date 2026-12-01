"""
Señalización WebRTC (SDP offer/answer e ICE candidates) aislada por sala.
El video y el audio viajan P2P entre participantes; Flask-SocketIO solo coordina el handshake.
"""
from __future__ import annotations

from typing import Optional
from backend.rooms import Participant, Room


def resolve_target_sid(
    room: Room,
    target_participant_id: str,
) -> Optional[str]:
    if not target_participant_id:
        return None
    target = room.participants.get(str(target_participant_id).strip())
    if not target or not target.connected:
        return None
    return target.sid


def build_signal_envelope(
    sender: Participant,
    payload_key: str,
    data: object,
) -> dict:
    return {
        "from_id": sender.participant_id,
        "from_username": sender.username,
        payload_key: data,
    }
