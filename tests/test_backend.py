"""
Pruebas automatizadas del backend de WatchParty (Flask + Socket.IO + WebRTC signaling + Chat + Sync).
"""
import os
import sys
import pytest

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from app import create_app


@pytest.fixture
def test_ctx():
    app, socketio, room_manager = create_app(async_mode="threading")
    app.config["TESTING"] = True
    http_client = app.test_client()
    return app, socketio, room_manager, http_client


def _drain(client):
    return client.get_received()


def test_http_health_ice_and_providers(test_ctx):
    _, _, _, http = test_ctx

    r_health = http.get("/api/health")
    assert r_health.status_code == 200
    assert r_health.get_json()["status"] == "ok"

    r_ice = http.get("/api/config/ice")
    assert r_ice.status_code == 200
    assert len(r_ice.get_json()["iceServers"]) >= 1

    # YouTube
    r_yt = http.post("/api/providers/detect", json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"})
    assert r_yt.status_code == 200
    assert r_yt.get_json()["supported"] is True
    assert r_yt.get_json()["provider"] == "youtube"
    assert r_yt.get_json()["video_id"] == "dQw4w9WgXcQ"

    # MP4 directo
    r_mp4 = http.post("/api/providers/detect", json={"url": "https://cdn.example.com/video/clip.mp4"})
    assert r_mp4.get_json()["supported"] is True
    assert r_mp4.get_json()["provider"] == "html5"

    # Sitio externo sin integración directa -> recomienda WebRTC Browser Streaming
    r_ext = http.post("/api/providers/detect", json={"url": "https://peliculas.ejemplo.com/ver/123"})
    assert r_ext.get_json()["supported"] is False
    assert r_ext.get_json()["recommended_mode"] == "stream"


def test_create_join_reconnect_and_leave_room(test_ctx):
    app, socketio, _, http = test_ctx

    res = http.post("/api/rooms", json={"name": "Cine Viernes"})
    assert res.status_code == 201
    room_data = res.get_json()
    code = room_data["code"]
    host_token = room_data["host_token"]
    assert len(code) == 8

    # Consultar sala sin exponer host_token
    info = http.get(f"/api/rooms/{code}").get_json()
    assert info["exists"] is True
    assert "host_token" not in info

    # Conectar anfitrión y participante
    host_c = socketio.test_client(app)
    guest_c = socketio.test_client(app)

    host_c.emit("join_room", {"code": code, "username": "Felipe", "client_token": host_token})
    host_events = _drain(host_c)
    joined_host = next(e for e in host_events if e["name"] == "room_joined")["args"][0]
    assert joined_host["is_host"] is True
    assert joined_host["username"] == "Felipe"

    guest_c.emit("join_room", {"code": code, "username": "Laura"})
    guest_events = _drain(guest_c)
    joined_guest = next(e for e in guest_events if e["name"] == "room_joined")["args"][0]
    assert joined_guest["is_host"] is False
    guest_token = joined_guest["client_token"]

    # Reconexión del invitado conservando su identidad
    guest_c.disconnect()
    guest_c2 = socketio.test_client(app)
    guest_c2.emit("join_room", {"code": code, "username": "Laura", "client_token": guest_token})
    rejoined = next(e for e in _drain(guest_c2) if e["name"] == "room_joined")["args"][0]
    assert rejoined["participant_id"] == joined_guest["participant_id"]
    assert rejoined["is_host"] is False


def test_chat_xss_sanitization_and_rate_limit(test_ctx):
    app, socketio, _, http = test_ctx
    room = http.post("/api/rooms", json={}).get_json()
    code = room["code"]

    c1 = socketio.test_client(app)
    c1.emit("join_room", {"code": code, "username": "Ana"})
    _drain(c1)

    # XSS debe quedar escapado
    c1.emit("chat_message", {"text": "<script>alert('xss')</script>"})
    ev = _drain(c1)
    msg_ev = next(e for e in ev if e["name"] == "chat_message")["args"][0]
    assert "<script>" not in msg_ev["text"]
    assert "&lt;script&gt;" in msg_ev["text"]

    # Mensaje vacío rechazado
    c1.emit("chat_message", {"text": "   "})
    err_ev = next(e for e in _drain(c1) if e["name"] == "room_error")["args"][0]
    assert err_ev["error"] == "MENSAJE_INVALIDO"

    # Rate limit (5 mensajes en 5s, el 6to debe bloquearse)
    for i in range(4):
        c1.emit("chat_message", {"text": f"hola {i}"})
    _drain(c1)
    c1.emit("chat_message", {"text": "spam"})
    rate_ev = next(e for e in _drain(c1) if e["name"] == "room_error")["args"][0]
    assert rate_ev["error"] == "RATE_LIMIT"


def test_webrtc_signaling_and_host_permissions(test_ctx):
    app, socketio, _, http = test_ctx
    room = http.post("/api/rooms", json={}).get_json()
    code = room["code"]
    host_token = room["host_token"]

    host_c = socketio.test_client(app)
    guest_c = socketio.test_client(app)

    host_c.emit("join_room", {"code": code, "username": "Host", "client_token": host_token})
    _drain(host_c)
    guest_c.emit("join_room", {"code": code, "username": "Guest"})
    guest_joined = next(e for e in _drain(guest_c) if e["name"] == "room_joined")["args"][0]
    guest_id = guest_joined["participant_id"]
    _drain(host_c)

    # Invitado NO puede iniciar transmisión ni controlar reproductor sincronizado
    guest_c.emit("stream_started", {"label": "Hack", "has_audio": True})
    err = next(e for e in _drain(guest_c) if e["name"] == "room_error")["args"][0]
    assert err["error"] == "SOLO_ANFITRION"

    # Anfitrión inicia transmisión y envía offer WebRTC al invitado
    host_c.emit("stream_started", {"label": "YouTube Tab", "has_audio": True})
    _drain(guest_c)
    host_c.emit("webrtc_offer", {"target_id": guest_id, "offer": {"type": "offer", "sdp": "fake-sdp"}})
    offer_ev = next(e for e in _drain(guest_c) if e["name"] == "webrtc_offer")["args"][0]
    assert offer_ev["offer"]["sdp"] == "fake-sdp"

    # Invitado responde con answer hacia el anfitrión
    host_id = offer_ev["from_id"]
    guest_c.emit("webrtc_answer", {"target_id": host_id, "answer": {"type": "answer", "sdp": "fake-ans"}})
    ans_ev = next(e for e in _drain(host_c) if e["name"] == "webrtc_answer")["args"][0]
    assert ans_ev["answer"]["sdp"] == "fake-ans"

    # Modo sincronizado solo por anfitrión
    host_c.emit("sync_control", {"action": "load", "source_url": "https://youtu.be/dQw4w9WgXcQ"})
    sync_ev = next(e for e in _drain(guest_c) if e["name"] == "sync_update")["args"][0]
    assert sync_ev["sync_state"]["provider"] == "youtube"
    assert sync_ev["sync_state"]["video_id"] == "dQw4w9WgXcQ"

    # Transferir rol de anfitrión al invitado
    host_c.emit("transfer_host", {"target_id": guest_id})
    hc_ev = next(e for e in _drain(guest_c) if e["name"] == "host_changed")["args"][0]
    assert hc_ev["new_host_id"] == guest_id
    # Ahora el invitado (nuevo anfitrión) sí puede cambiar de modo
    guest_c.emit("set_mode", {"mode": "stream"})
    mc_ev = next(e for e in _drain(host_c) if e["name"] == "mode_changed")["args"][0]
    assert mc_ev["mode"] == "stream"


def test_voice_chat_signaling_and_mute(test_ctx):
    app, socketio, _, http = test_ctx
    room = http.post("/api/rooms", json={}).get_json()
    code = room["code"]
    host_token = room["host_token"]

    host_c = socketio.test_client(app)
    guest_c = socketio.test_client(app)

    host_c.emit("join_room", {"code": code, "username": "Host", "client_token": host_token})
    host_id = next(e for e in _drain(host_c) if e["name"] == "room_joined")["args"][0]["participant_id"]
    guest_c.emit("join_room", {"code": code, "username": "Guest"})
    guest_id = next(e for e in _drain(guest_c) if e["name"] == "room_joined")["args"][0]["participant_id"]
    _drain(host_c)

    # Ambos entran al chat de voz y actualizan estado
    host_c.emit("voice_join")
    vp_ev = next(e for e in _drain(guest_c) if e["name"] == "voice_peer_joined")["args"][0]
    assert vp_ev["participant_id"] == host_id

    guest_c.emit("voice_join")
    _drain(host_c)

    # Invitado envía oferta de voz al anfitrión y anfitrión responde
    guest_c.emit("voice_offer", {"target_id": host_id, "offer": {"type": "offer", "sdp": "voice-sdp"}})
    vo_ev = next(e for e in _drain(host_c) if e["name"] == "voice_offer")["args"][0]
    assert vo_ev["offer"]["sdp"] == "voice-sdp"

    host_c.emit("voice_answer", {"target_id": guest_id, "answer": {"type": "answer", "sdp": "voice-ans"}})
    va_ev = next(e for e in _drain(guest_c) if e["name"] == "voice_answer")["args"][0]
    assert va_ev["answer"]["sdp"] == "voice-ans"

    # Toggle mute y salir de voz
    guest_c.emit("voice_mute_toggle", {"muted": True})
    pu_ev = next(e for e in _drain(host_c) if e["name"] == "participants_updated")["args"][0]
    guest_state = next(p for p in pu_ev["participants"] if p["participant_id"] == guest_id)
    assert guest_state["voice_active"] is True
    assert guest_state["voice_muted"] is True

    guest_c.emit("voice_leave")
    vl_ev = next(e for e in _drain(host_c) if e["name"] == "voice_peer_left")["args"][0]
    assert vl_ev["participant_id"] == guest_id
