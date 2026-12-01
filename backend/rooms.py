"""
Gestión de salas privadas, participantes y tokens temporales de identidad.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
import re
import secrets
import string
from typing import Dict, List, Optional


ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
ROOM_CODE_LEN = 8


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def sanitize_display_name(raw_name: str, max_len: int = 24) -> str:
    cleaned = re.sub(r"[\x00-\x1f\x7f<>\"'&]", "", (raw_name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned)
    if not cleaned:
        return "Invitado"
    return cleaned[:max_len]


@dataclass
class Participant:
    sid: str
    participant_id: str
    token: str
    username: str
    is_host: bool = False
    connected: bool = True
    voice_active: bool = False
    voice_muted: bool = True
    joined_at: str = field(default_factory=utc_now_iso)

    def to_public_dict(self) -> dict:
        return {
            "participant_id": self.participant_id,
            "username": self.username,
            "is_host": self.is_host,
            "connected": self.connected,
            "voice_active": self.voice_active,
            "voice_muted": self.voice_muted,
            "joined_at": self.joined_at,
        }


@dataclass
class Room:
    code: str
    name: str
    host_token: str
    created_at: str = field(default_factory=utc_now_iso)
    mode: str = "stream"  # "stream" (WebRTC getDisplayMedia) | "sync" (YouTube / MP4)
    is_streaming: bool = False
    stream_label: str = ""
    has_audio: bool = False
    sync_state: dict = field(
        default_factory=lambda: {
            "provider": None,
            "source_url": "",
            "video_id": "",
            "playing": False,
            "current_time": 0.0,
            "playback_rate": 1.0,
            "updated_at": utc_now_iso(),
        }
    )
    participants: Dict[str, Participant] = field(default_factory=dict)  # keyed by participant_id
    sid_to_participant: Dict[str, str] = field(default_factory=dict)  # sid -> participant_id

    def get_host(self) -> Optional[Participant]:
        for p in self.participants.values():
            if p.is_host and p.connected:
                return p
        return None

    def active_participants(self) -> List[dict]:
        return [p.to_public_dict() for p in self.participants.values() if p.connected]

    def to_state_dict(self) -> dict:
        host = self.get_host()
        return {
            "code": self.code,
            "name": self.name,
            "mode": self.mode,
            "is_streaming": self.is_streaming,
            "stream_label": self.stream_label,
            "has_audio": self.has_audio,
            "host_id": host.participant_id if host else None,
            "host_name": host.username if host else None,
            "sync_state": dict(self.sync_state),
            "participants": self.active_participants(),
        }


class RoomManager:
    """Administra salas privadas en memoria con identificadores aleatorios."""

    def __init__(self, max_participants: int = 8) -> None:
        self._rooms: Dict[str, Room] = {}
        self._max_participants = max_participants

    def _generate_unique_code(self) -> str:
        for _ in range(20):
            code = "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(ROOM_CODE_LEN))
            if code not in self._rooms:
                return code
        return secrets.token_urlsafe(6).upper()[:10]

    def create_room(self, room_name: str = "") -> Room:
        code = self._generate_unique_code()
        clean_name = sanitize_display_name(room_name, max_len=40) if room_name else f"Sala {code[:4]}"
        host_token = secrets.token_urlsafe(24)
        room = Room(code=code, name=clean_name, host_token=host_token)
        self._rooms[code] = room
        return room

    def get_room(self, code: str) -> Optional[Room]:
        if not code:
            return None
        return self._rooms.get(code.strip().upper())

    def join_room(
        self,
        code: str,
        sid: str,
        username: str,
        client_token: Optional[str] = None,
    ) -> tuple[Optional[Room], Optional[Participant], Optional[str]]:
        room = self.get_room(code)
        if not room:
            return None, None, "La sala no existe o ha expirado."

        clean_name = sanitize_display_name(username)
        token = (client_token or "").strip()

        # Reconexión por token existente
        existing: Optional[Participant] = None
        if token:
            for p in room.participants.values():
                if p.token == token:
                    existing = p
                    break

        if existing:
            # Limpiar sid previo si quedó colgado
            old_sid = existing.sid
            if old_sid in room.sid_to_participant:
                room.sid_to_participant.pop(old_sid, None)
            existing.sid = sid
            existing.connected = True
            if username and username.strip():
                existing.username = clean_name
            room.sid_to_participant[sid] = existing.participant_id
            return room, existing, None

        active_count = sum(1 for p in room.participants.values() if p.connected)
        if active_count >= self._max_participants:
            return None, None, f"La sala alcanzó el límite máximo de {self._max_participants} participantes."

        # El primer usuario o quien presente el host_token asume el rol de anfitrión
        has_active_host = room.get_host() is not None
        is_host = (token == room.host_token) or (not has_active_host and len(room.participants) == 0)
        new_token = room.host_token if is_host else secrets.token_urlsafe(24)
        participant_id = secrets.token_hex(6)

        participant = Participant(
            sid=sid,
            participant_id=participant_id,
            token=new_token,
            username=clean_name,
            is_host=is_host,
            connected=True,
        )
        room.participants[participant_id] = participant
        room.sid_to_participant[sid] = participant_id
        return room, participant, None

    def transfer_host(
        self,
        room: Room,
        current_host: Participant,
        target_participant_id: str,
    ) -> tuple[Optional[Participant], bool, Optional[str]]:
        target = room.participants.get(str(target_participant_id).strip())
        if not target or not target.connected:
            return None, False, "El participante seleccionado no está conectado."
        if target.participant_id == current_host.participant_id:
            return None, False, "Ya eres el anfitrión."

        stopped_stream = False
        if room.is_streaming:
            room.is_streaming = False
            room.stream_label = ""
            room.has_audio = False
            stopped_stream = True

        current_host.is_host = False
        target.is_host = True
        room.host_token = target.token
        return target, stopped_stream, None

    def get_by_sid(self, sid: str) -> tuple[Optional[Room], Optional[Participant]]:
        for room in self._rooms.values():
            pid = room.sid_to_participant.get(sid)
            if pid and pid in room.participants:
                return room, room.participants[pid]
        return None, None

    def leave_by_sid(self, sid: str) -> tuple[Optional[Room], Optional[Participant], bool]:
        room, participant = self.get_by_sid(sid)
        if not room or not participant:
            return None, None, False

        room.sid_to_participant.pop(sid, None)
        participant.connected = False
        participant.voice_active = False
        participant.voice_muted = True
        was_streaming = False

        if participant.is_host and room.is_streaming:
            room.is_streaming = False
            room.stream_label = ""
            room.has_audio = False
            was_streaming = True

        # Si no queda nadie conectado ni host reciente, mantenemos la sala temporalmente
        # para permitir reconexiones rápidas durante la sesión, pero si nadie queda y no hay historial
        # se puede limpiar cuando supere cierto límite.
        return room, participant, was_streaming

    def room_count(self) -> int:
        return len(self._rooms)
