"""
Módulo de Chat en tiempo real: sanitización anti-XSS, validación y anti-spam.
"""
from __future__ import annotations

from collections import defaultdict, deque
from datetime import datetime, timezone
import html
import re
import time
from typing import Deque, Dict, Optional


class ChatService:
    """Valida, sanitiza y limita la frecuencia de mensajes del chat por participante."""

    def __init__(self, max_len: int = 500, max_count: int = 5, window_sec: float = 5.0) -> None:
        self._max_len = max_len
        self._max_count = max_count
        self._window_sec = window_sec
        self._rate_history: Dict[str, Deque[float]] = defaultdict(deque)

    def sanitize_message(self, raw_text: str) -> tuple[Optional[str], Optional[str]]:
        if not isinstance(raw_text, str):
            return None, "Formato de mensaje inválido."

        # Eliminar caracteres de control invisibles salvo saltos de línea simples
        cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", raw_text).strip()
        if not cleaned:
            return None, "El mensaje no puede estar vacío."

        if len(cleaned) > self._max_len:
            return None, f"El mensaje supera el máximo de {self._max_len} caracteres."

        # Escapar HTML para neutralizar cualquier intento de XSS incluso si el cliente fallara
        safe_text = html.escape(cleaned, quote=True)
        return safe_text, None

    def check_rate_limit(self, participant_key: str, now_ts: Optional[float] = None) -> bool:
        now = now_ts if now_ts is not None else time.monotonic()
        bucket = self._rate_history[participant_key]
        while bucket and (now - bucket[0]) > self._window_sec:
            bucket.popleft()
        if len(bucket) >= self._max_count:
            return False
        bucket.append(now)
        return True

    def build_user_message(self, participant_id: str, username: str, text: str) -> dict:
        return {
            "type": "user",
            "participant_id": participant_id,
            "username": username,
            "text": text,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }

    def build_system_message(self, text: str, level: str = "info") -> dict:
        return {
            "type": "system",
            "level": level,
            "text": html.escape(text, quote=True),
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
