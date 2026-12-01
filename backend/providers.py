"""
Adaptadores y detección de proveedores de video para el Modo Reproductor Sincronizado.
Si una URL no es compatible con incrustación directa, recomienda Modo Browser Streaming (WebRTC).
"""
from __future__ import annotations

import re
from urllib.parse import parse_qs, urlparse


YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
DIRECT_VIDEO_EXTS = (".mp4", ".webm", ".ogg", ".mov")


def extract_youtube_id(url: str) -> str | None:
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return None

    host = (parsed.hostname or "").lower()
    path = parsed.path or ""

    if host in ("youtu.be", "www.youtu.be"):
        candidate = path.lstrip("/").split("/")[0]
        return candidate if YOUTUBE_ID_RE.match(candidate) else None

    if host in ("youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"):
        if path == "/watch":
            vid = parse_qs(parsed.query).get("v", [None])[0]
            return vid if vid and YOUTUBE_ID_RE.match(vid) else None
        for prefix in ("/embed/", "/shorts/", "/live/", "/v/"):
            if path.startswith(prefix):
                candidate = path[len(prefix):].split("/")[0]
                return candidate if YOUTUBE_ID_RE.match(candidate) else None

    return None


def detect_video_source(raw_url: str) -> dict:
    """
    Analiza una URL proporcionada por el anfitrión y determina si es compatible
    con el Reproductor Sincronizado o si requiere Browser Streaming (WebRTC).
    """
    url = (raw_url or "").strip()
    if not url:
        return {
            "supported": False,
            "provider": None,
            "recommended_mode": "stream",
            "reason": "Ingresa una URL válida para analizarla.",
        }

    try:
        parsed = urlparse(url)
    except ValueError:
        return {
            "supported": False,
            "provider": None,
            "recommended_mode": "stream",
            "reason": "La URL ingresada no tiene un formato válido.",
        }

    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return {
            "supported": False,
            "provider": None,
            "recommended_mode": "stream",
            "reason": "Solo se admiten URLs HTTP o HTTPS.",
        }

    yt_id = extract_youtube_id(url)
    if yt_id:
        return {
            "supported": True,
            "provider": "youtube",
            "video_id": yt_id,
            "source_url": url,
            "recommended_mode": "sync",
            "reason": "Fuente compatible con Reproductor Sincronizado de YouTube.",
        }

    lower_path = (parsed.path or "").lower()
    if lower_path.endswith(DIRECT_VIDEO_EXTS):
        return {
            "supported": True,
            "provider": "html5",
            "video_id": "",
            "source_url": url,
            "recommended_mode": "sync",
            "reason": "Video directo compatible con Reproductor HTML5 sincronizado.",
        }

    return {
        "supported": False,
        "provider": "external",
        "video_id": "",
        "source_url": url,
        "recommended_mode": "stream",
        "reason": (
            "Este sitio no permite incrustación o control externo garantizado. "
            "Usa el modo 'Compartir pestaña / pantalla' (WebRTC) para verlo juntos sin restricciones."
        ),
    }
