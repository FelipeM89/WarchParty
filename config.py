"""
Configuración centralizada de WatchParty.
Lee variables de entorno para desarrollo y producción (Render / Gunicorn).
"""
import os
from dotenv import load_dotenv

load_dotenv()


def _parse_list(value: str, default: list[str]) -> list[str]:
    if not value:
        return default
    items = [item.strip() for item in value.split(",") if item.strip()]
    return items or default


class Config:
    SECRET_KEY = os.environ.get("SECRET_KEY") or os.urandom(32).hex()
    DEBUG = os.environ.get("FLASK_DEBUG", "0").lower() in ("1", "true", "yes")
    HOST = os.environ.get("HOST", "0.0.0.0")
    PORT = int(os.environ.get("PORT", "5000"))

    # CORS: en producción definir CORS_ORIGINS="https://tu-app.onrender.com"
    CORS_ORIGINS = os.environ.get("CORS_ORIGINS", "*")

    # Seguridad de salas y chat
    MAX_PARTICIPANTS_PER_ROOM = int(os.environ.get("MAX_PARTICIPANTS_PER_ROOM", "8"))
    MAX_USERNAME_LEN = 24
    MAX_CHAT_LEN = 500
    CHAT_RATE_LIMIT_COUNT = 5
    CHAT_RATE_LIMIT_WINDOW_SEC = 5.0

    # Servidores STUN públicos por defecto
    STUN_SERVERS = _parse_list(
        os.environ.get("STUN_SERVERS", ""),
        [
            "stun:stun.l.google.com:19302",
            "stun:stun1.l.google.com:19302",
        ],
    )

    # Servidor TURN opcional (para redes con NAT simétrico / firewalls estrictos)
    TURN_URLS = _parse_list(os.environ.get("TURN_URLS", ""), [])
    TURN_USERNAME = os.environ.get("TURN_USERNAME", "")
    TURN_CREDENTIAL = os.environ.get("TURN_CREDENTIAL", "")

    @classmethod
    def get_ice_servers(cls) -> list[dict]:
        ice_servers: list[dict] = [{"urls": url} for url in cls.STUN_SERVERS]
        if cls.TURN_URLS:
            turn_entry: dict = {"urls": cls.TURN_URLS}
            if cls.TURN_USERNAME:
                turn_entry["username"] = cls.TURN_USERNAME
            if cls.TURN_CREDENTIAL:
                turn_entry["credential"] = cls.TURN_CREDENTIAL
            ice_servers.append(turn_entry)
        return ice_servers
