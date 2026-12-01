"""
Manejadores de eventos Socket.IO para salas, chat, sincronización y señalización WebRTC.
"""
from __future__ import annotations

from flask import request
from flask_socketio import SocketIO, emit, join_room as sio_join_room, leave_room as sio_leave_room

from backend.chat import ChatService
from backend.permissions import validate_host_action, validate_room_membership
from backend.rooms import RoomManager
from backend.signaling import build_signal_envelope, resolve_target_sid
from backend.sync import apply_sync_event


def register_socket_handlers(
    socketio: SocketIO,
    room_manager: RoomManager,
    chat_service: ChatService,
) -> None:
    @socketio.on("join_room")
    def on_join_room(data):
        payload = data if isinstance(data, dict) else {}
        code = str(payload.get("code", "")).strip().upper()
        username = str(payload.get("username", "")).strip()
        client_token = payload.get("client_token")

        room, participant, err = room_manager.join_room(
            code=code,
            sid=request.sid,
            username=username,
            client_token=client_token,
        )
        if err or not room or not participant:
            emit("room_error", {"error": "JOIN_FAILED", "message": err or "No se pudo unir a la sala."})
            return

        sio_join_room(room.code)
        emit(
            "room_joined",
            {
                "participant_id": participant.participant_id,
                "username": participant.username,
                "is_host": participant.is_host,
                "client_token": participant.token,
                "room": room.to_state_dict(),
            },
        )
        emit(
            "participants_updated",
            {"participants": room.active_participants(), "host_id": room.get_host().participant_id if room.get_host() else None},
            to=room.code,
        )
        sys_msg = chat_service.build_system_message(
            f"{participant.username} se unió a la sala."
        )
        emit("chat_message", sys_msg, to=room.code)

    @socketio.on("leave_room")
    def on_leave_room():
        _handle_disconnect_or_leave(request.sid)

    @socketio.on("disconnect")
    def on_disconnect():
        _handle_disconnect_or_leave(request.sid)

    def _handle_disconnect_or_leave(sid: str) -> None:
        room, participant, stopped_stream = room_manager.leave_by_sid(sid)
        if not room or not participant:
            return
        sio_leave_room(room.code)
        emit(
            "participants_updated",
            {
                "participants": room.active_participants(),
                "host_id": room.get_host().participant_id if room.get_host() else None,
            },
            to=room.code,
        )
        emit(
            "participant_left",
            {"participant_id": participant.participant_id, "username": participant.username},
            to=room.code,
        )
        emit(
            "voice_peer_left",
            {"participant_id": participant.participant_id},
            to=room.code,
        )
        if stopped_stream:
            emit("stream_stopped", {"reason": "El anfitrión se desconectó."}, to=room.code)
            emit(
                "chat_message",
                chat_service.build_system_message("La transmisión finalizó porque el anfitrión salió.", level="warn"),
                to=room.code,
            )
        emit(
            "chat_message",
            chat_service.build_system_message(f"{participant.username} salió de la sala."),
            to=room.code,
        )

    @socketio.on("chat_message")
    def on_chat_message(data):
        room, participant = room_manager.get_by_sid(request.sid)
        ok, err = validate_room_membership(room, participant)
        if not ok or not room or not participant:
            emit("room_error", {"error": "NO_AUTORIZADO", "message": err or "No autorizado."})
            return

        payload = data if isinstance(data, dict) else {}
        rate_key = f"{room.code}:{participant.participant_id}"
        if not chat_service.check_rate_limit(rate_key):
            emit("room_error", {"error": "RATE_LIMIT", "message": "Estás enviando mensajes demasiado rápido. Espera un momento."})
            return

        safe_text, msg_err = chat_service.sanitize_message(payload.get("text", ""))
        if msg_err or not safe_text:
            emit("room_error", {"error": "MENSAJE_INVALIDO", "message": msg_err or "Mensaje inválido."})
            return

        msg = chat_service.build_user_message(
            participant_id=participant.participant_id,
            username=participant.username,
            text=safe_text,
        )
        emit("chat_message", msg, to=room.code)

    @socketio.on("set_mode")
    def on_set_mode(data):
        room, participant = room_manager.get_by_sid(request.sid)
        ok, err = validate_host_action(room, participant, "cambiar el modo de reproducción")
        if not ok or not room:
            emit("room_error", {"error": "SOLO_ANFITRION", "message": err or "Solo el anfitrión puede cambiar de modo."})
            return

        payload = data if isinstance(data, dict) else {}
        mode = str(payload.get("mode", "")).strip().lower()
        if mode not in ("stream", "sync"):
            emit("room_error", {"error": "MODO_INVALIDO", "message": "Modo no válido."})
            return

        room.mode = mode
        if mode == "sync" and room.is_streaming:
            room.is_streaming = False
            room.stream_label = ""
            room.has_audio = False
            emit("stream_stopped", {"reason": "El anfitrión cambió al modo reproductor sincronizado."}, to=room.code)

        emit("mode_changed", {"mode": room.mode}, to=room.code)

    @socketio.on("transfer_host")
    def on_transfer_host(data):
        room, participant = room_manager.get_by_sid(request.sid)
        ok, err = validate_host_action(room, participant, "transferir el rol de anfitrión")
        if not ok or not room or not participant:
            emit("room_error", {"error": "SOLO_ANFITRION", "message": err or "Solo el anfitrión puede transferir el rol."})
            return

        payload = data if isinstance(data, dict) else {}
        target_id = str(payload.get("target_id", "")).strip()
        new_host, stopped_stream, transfer_err = room_manager.transfer_host(room, participant, target_id)
        if transfer_err or not new_host:
            emit("room_error", {"error": "TRANSFER_FAILED", "message": transfer_err or "No se pudo transferir el rol."})
            return

        if stopped_stream:
            emit("stream_stopped", {"reason": "El anfitrión cambió."}, to=room.code)

        emit(
            "host_changed",
            {
                "new_host_id": new_host.participant_id,
                "new_host_name": new_host.username,
            },
            to=room.code,
        )
        emit(
            "participants_updated",
            {"participants": room.active_participants(), "host_id": new_host.participant_id},
            to=room.code,
        )
        emit(
            "chat_message",
            chat_service.build_system_message(f"{new_host.username} ahora es el anfitrión.", level="info"),
            to=room.code,
        )

    @socketio.on("stream_started")
    def on_stream_started(data):
        room, participant = room_manager.get_by_sid(request.sid)
        ok, err = validate_host_action(room, participant, "iniciar la transmisión")
        if not ok or not room or not participant:
            emit("room_error", {"error": "SOLO_ANFITRION", "message": err or "No autorizado."})
            return

        payload = data if isinstance(data, dict) else {}
        room.mode = "stream"
        room.is_streaming = True
        room.stream_label = str(payload.get("label", "Pantalla compartida"))[:60]
        room.has_audio = bool(payload.get("has_audio", False))

        emit(
            "stream_started",
            {
                "host_id": participant.participant_id,
                "host_name": participant.username,
                "label": room.stream_label,
                "has_audio": room.has_audio,
            },
            to=room.code,
        )
        audio_note = "con audio" if room.has_audio else "sin audio"
        emit(
            "chat_message",
            chat_service.build_system_message(f"{participant.username} inició la transmisión ({audio_note}).", level="success"),
            to=room.code,
        )

    @socketio.on("stream_stopped")
    def on_stream_stopped(data=None):
        room, participant = room_manager.get_by_sid(request.sid)
        ok, err = validate_host_action(room, participant, "detener la transmisión")
        if not ok or not room or not participant:
            emit("room_error", {"error": "SOLO_ANFITRION", "message": err or "No autorizado."})
            return

        room.is_streaming = False
        room.stream_label = ""
        room.has_audio = False
        emit("stream_stopped", {"reason": "El anfitrión detuvo la transmisión."}, to=room.code)
        emit(
            "chat_message",
            chat_service.build_system_message(f"{participant.username} dejó de compartir."),
            to=room.code,
        )

    @socketio.on("webrtc_request_offer")
    def on_webrtc_request_offer():
        room, participant = room_manager.get_by_sid(request.sid)
        ok, err = validate_room_membership(room, participant)
        if not ok or not room or not participant:
            return
        host = room.get_host()
        if host and host.participant_id != participant.participant_id and room.is_streaming:
            emit(
                "webrtc_request_offer",
                {
                    "participant_id": participant.participant_id,
                    "username": participant.username,
                },
                to=host.sid,
            )

    @socketio.on("webrtc_offer")
    def on_webrtc_offer(data):
        room, participant = room_manager.get_by_sid(request.sid)
        ok, _ = validate_host_action(room, participant, "enviar oferta WebRTC")
        if not ok or not room or not participant or not isinstance(data, dict):
            return
        target_sid = resolve_target_sid(room, data.get("target_id", ""))
        if not target_sid:
            return
        emit("webrtc_offer", build_signal_envelope(participant, "offer", data.get("offer")), to=target_sid)

    @socketio.on("webrtc_answer")
    def on_webrtc_answer(data):
        room, participant = room_manager.get_by_sid(request.sid)
        ok, _ = validate_room_membership(room, participant)
        if not ok or not room or not participant or not isinstance(data, dict):
            return
        target_sid = resolve_target_sid(room, data.get("target_id", ""))
        if not target_sid:
            return
        emit("webrtc_answer", build_signal_envelope(participant, "answer", data.get("answer")), to=target_sid)

    @socketio.on("webrtc_ice_candidate")
    def on_webrtc_ice_candidate(data):
        room, participant = room_manager.get_by_sid(request.sid)
        ok, _ = validate_room_membership(room, participant)
        if not ok or not room or not participant or not isinstance(data, dict):
            return
        target_sid = resolve_target_sid(room, data.get("target_id", ""))
        if not target_sid:
            return
        emit(
            "webrtc_ice_candidate",
            build_signal_envelope(participant, "candidate", data.get("candidate")),
            to=target_sid,
        )

    @socketio.on("sync_control")
    def on_sync_control(data):
        room, participant = room_manager.get_by_sid(request.sid)
        ok, err = validate_host_action(room, participant, "controlar el reproductor sincronizado")
        if not ok or not room or not participant:
            emit("room_error", {"error": "SOLO_ANFITRION", "message": err or "Solo el anfitrión controla la reproducción."})
            return

        result, sync_err = apply_sync_event(room, data)
        if sync_err or not result:
            emit("room_error", {"error": "SYNC_ERROR", "message": sync_err or "Error de sincronización."})
            return

        emit("sync_update", result, to=room.code)

    # =====================================================================
    # Señalización de Chat de Voz P2P (Mesh entre participantes en voz)
    # =====================================================================

    def _relay_voice_signal(event_name: str, payload_key: str, data) -> None:
        room, participant = room_manager.get_by_sid(request.sid)
        ok, _ = validate_room_membership(room, participant)
        if not ok or not room or not participant or not isinstance(data, dict):
            return
        target_sid = resolve_target_sid(room, data.get("target_id", ""))
        if not target_sid:
            return
        emit(event_name, build_signal_envelope(participant, payload_key, data.get(payload_key)), to=target_sid)

    @socketio.on("voice_join")
    def on_voice_join():
        room, participant = room_manager.get_by_sid(request.sid)
        ok, err = validate_room_membership(room, participant)
        if not ok or not room or not participant:
            emit("room_error", {"error": "NO_AUTORIZADO", "message": err or "No autorizado."})
            return

        participant.voice_active = True
        participant.voice_muted = False
        host = room.get_host()
        emit(
            "participants_updated",
            {"participants": room.active_participants(), "host_id": host.participant_id if host else None},
            to=room.code,
        )
        emit(
            "voice_peer_joined",
            {
                "participant_id": participant.participant_id,
                "username": participant.username,
            },
            to=room.code,
        )

    @socketio.on("voice_leave")
    def on_voice_leave():
        room, participant = room_manager.get_by_sid(request.sid)
        ok, _ = validate_room_membership(room, participant)
        if not ok or not room or not participant:
            return

        participant.voice_active = False
        participant.voice_muted = True
        host = room.get_host()
        emit(
            "participants_updated",
            {"participants": room.active_participants(), "host_id": host.participant_id if host else None},
            to=room.code,
        )
        emit("voice_peer_left", {"participant_id": participant.participant_id}, to=room.code)

    @socketio.on("voice_mute_toggle")
    def on_voice_mute_toggle(data):
        room, participant = room_manager.get_by_sid(request.sid)
        ok, _ = validate_room_membership(room, participant)
        if not ok or not room or not participant:
            return
        payload = data if isinstance(data, dict) else {}
        participant.voice_muted = bool(payload.get("muted", True))
        host = room.get_host()
        emit(
            "participants_updated",
            {"participants": room.active_participants(), "host_id": host.participant_id if host else None},
            to=room.code,
        )

    @socketio.on("voice_offer")
    def on_voice_offer(data):
        _relay_voice_signal("voice_offer", "offer", data)

    @socketio.on("voice_answer")
    def on_voice_answer(data):
        _relay_voice_signal("voice_answer", "answer", data)

    @socketio.on("voice_ice_candidate")
    def on_voice_ice_candidate(data):
        _relay_voice_signal("voice_ice_candidate", "candidate", data)
