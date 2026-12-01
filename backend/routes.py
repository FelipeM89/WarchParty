"""
Rutas HTTP de Flask para WatchParty (páginas y API REST de salas/configuración).
"""
from __future__ import annotations

import socket
from flask import Blueprint, jsonify, render_template, request
from backend.providers import detect_video_source
from backend.rooms import RoomManager
from config import Config


def _detect_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except OSError:
        try:
            return socket.gethostbyname(socket.gethostname())
        except OSError:
            return "127.0.0.1"


def create_routes_blueprint(room_manager: RoomManager) -> Blueprint:
    bp = Blueprint("main", __name__)

    @bp.route("/")
    def index():
        return render_template("index.html")

    @bp.route("/room/<code>")
    def room_page(code: str):
        return render_template("room.html", room_code=code.strip().upper())

    @bp.route("/api/health")
    def health():
        return jsonify({
            "status": "ok",
            "rooms_active": room_manager.room_count(),
        }), 200

    @bp.route("/api/network-info")
    def network_info():
        return jsonify({"lan_ip": _detect_lan_ip()}), 200

    @bp.route("/api/config/ice")
    def ice_config():
        return jsonify({
            "iceServers": Config.get_ice_servers(),
            "turnConfigured": bool(Config.TURN_URLS),
        }), 200

    @bp.route("/api/rooms", methods=["POST"])
    def create_room():
        data = request.get_json(silent=True) or {}
        room_name = str(data.get("name", "")).strip()
        room = room_manager.create_room(room_name=room_name)
        return jsonify({
            "code": room.code,
            "name": room.name,
            "host_token": room.host_token,
            "invite_path": f"/room/{room.code}",
        }), 201

    @bp.route("/api/rooms/<code>", methods=["GET"])
    def get_room_info(code: str):
        room = room_manager.get_room(code)
        if not room:
            return jsonify({
                "exists": False,
                "error": "SALA_NO_ENCONTRADA",
                "mensaje": "La sala solicitada no existe o ya cerró.",
            }), 404
        return jsonify({
            "exists": True,
            "code": room.code,
            "name": room.name,
            "participant_count": len(room.active_participants()),
            "mode": room.mode,
            "is_streaming": room.is_streaming,
        }), 200

    @bp.route("/api/providers/detect", methods=["POST"])
    def detect_provider():
        data = request.get_json(silent=True) or {}
        url = str(data.get("url", "")).strip()
        result = detect_video_source(url)
        return jsonify(result), 200

    return bp
