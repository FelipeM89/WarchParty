"""
Validación de permisos de sala y control de roles (anfitrión vs participante).
"""
from __future__ import annotations

from typing import Optional
from backend.rooms import Participant, Room


def validate_room_membership(
    room: Optional[Room],
    participant: Optional[Participant],
) -> tuple[bool, Optional[str]]:
    if not room or not participant or not participant.connected:
        return False, "No perteneces a esta sala o tu sesión expiró."
    return True, None


def validate_host_action(
    room: Optional[Room],
    participant: Optional[Participant],
    action_name: str = "esta acción",
) -> tuple[bool, Optional[str]]:
    ok, err = validate_room_membership(room, participant)
    if not ok:
        return False, err
    if not participant.is_host:
        return False, f"Solo el anfitrión puede realizar {action_name}."
    return True, None
