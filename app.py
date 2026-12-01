"""
Punto de entrada y Composition Root de WatchParty.
"""
from __future__ import annotations

import os
import sys

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from flask import Flask
from flask_cors import CORS
from flask_socketio import SocketIO

from backend.chat import ChatService
from backend.rooms import RoomManager
from backend.routes import create_routes_blueprint
from backend.socket_handlers import register_socket_handlers
from config import Config


def create_app(async_mode: str | None = None) -> tuple[Flask, SocketIO, RoomManager]:
    app = Flask(__name__, template_folder="templates", static_folder="static")
    app.config["SECRET_KEY"] = Config.SECRET_KEY

    CORS(app, resources={r"/api/*": {"origins": Config.CORS_ORIGINS}})

    mode = async_mode
    if mode is None:
        # En tests o si eventlet no se desea forzar, permitir override;
        # en producción/local usamos eventlet si está disponible.
        try:
            import eventlet  # noqa: F401
            mode = "eventlet"
        except ImportError:
            mode = "threading"

    socketio = SocketIO(
        app,
        cors_allowed_origins=Config.CORS_ORIGINS,
        async_mode=mode,
        ping_interval=20,
        ping_timeout=60,
    )

    room_manager = RoomManager(max_participants=Config.MAX_PARTICIPANTS_PER_ROOM)
    chat_service = ChatService(
        max_len=Config.MAX_CHAT_LEN,
        max_count=Config.CHAT_RATE_LIMIT_COUNT,
        window_sec=Config.CHAT_RATE_LIMIT_WINDOW_SEC,
    )

    app.register_blueprint(create_routes_blueprint(room_manager))
    register_socket_handlers(socketio, room_manager, chat_service)

    return app, socketio, room_manager


app, socketio, room_manager = create_app()


if __name__ == "__main__":
    print("==========================================")
    print("WatchParty — Universal Watch Together")
    print(f"Servidor escuchando en http://{Config.HOST}:{Config.PORT}")
    print("==========================================")
    socketio.run(app, host=Config.HOST, port=Config.PORT, debug=Config.DEBUG)
