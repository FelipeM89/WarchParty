/**
 * Orquestador principal de la sala WatchParty:
 * Conecta Socket.IO, WebRTC (Modo 1), Reproductor Sincronizado (Modo 2),
 * Participantes y Chat en tiempo real.
 */
import { ChatController } from "./chat.js";
import { MediaCaptureManager } from "./media_capture.js";
import { SyncedPlayerManager } from "./providers.js";
import { copyToClipboard, escapeHtml, getInitials, showToast } from "./utils.js";
import { VoiceChatManager } from "./voice.js";
import { WebRTCManager } from "./webrtc.js";

const USERNAME_KEY = "watchparty_username";

document.addEventListener("DOMContentLoaded", async () => {
  const roomCode = document.body.dataset.roomCode;
  const tokenKey = `wp_token_${roomCode}`;

  // Elementos UI
  const roomNameEl = document.getElementById("room-name-title");
  const roomCodeBadge = document.getElementById("room-code-badge");
  const copyInviteBtn = document.getElementById("copy-invite-btn");
  const leaveRoomBtn = document.getElementById("leave-room-btn");
  const connIndicator = document.getElementById("conn-indicator");
  const connText = document.getElementById("conn-text");
  const roleBadge = document.getElementById("role-badge");
  const streamStatusPill = document.getElementById("stream-status-pill");
  const participantsListEl = document.getElementById("participants-list");
  const participantsCountEl = document.getElementById("participants-count");

  // Escenario de video
  const streamStage = document.getElementById("stream-stage");
  const streamVideo = document.getElementById("stream-video");
  const streamPlaceholder = document.getElementById("stream-placeholder");
  const unmuteOverlayBtn = document.getElementById("unmute-overlay-btn");
  const syncStage = document.getElementById("sync-stage");
  const syncEmpty = document.getElementById("sync-empty");
  const autoplayOverlayBtn = document.getElementById("autoplay-overlay-btn");

  // Controles del anfitrión
  const hostControlsBar = document.getElementById("host-controls-bar");
  const modeStreamBtn = document.getElementById("mode-stream-btn");
  const modeSyncBtn = document.getElementById("mode-sync-btn");
  const openShareModalBtn = document.getElementById("open-share-modal-btn");
  const stopShareBtn = document.getElementById("stop-share-btn");
  const syncUrlPanel = document.getElementById("sync-url-panel");
  const syncUrlInput = document.getElementById("sync-url-input");
  const syncLoadBtn = document.getElementById("sync-load-btn");
  const syncDetectHint = document.getElementById("sync-detect-hint");
  const syncPlayBtn = document.getElementById("sync-play-btn");
  const syncPauseBtn = document.getElementById("sync-pause-btn");
  const syncSeekBackBtn = document.getElementById("sync-seek-back-btn");
  const syncSeekFwdBtn = document.getElementById("sync-seek-fwd-btn");

  // Modal de compartir pantalla / pestaña
  const shareModal = document.getElementById("share-modal");
  const closeShareModalBtn = document.getElementById("close-share-modal-btn");
  const confirmStartShareBtn = document.getElementById("confirm-start-share-btn");

  // Modal de nombre de usuario si entra directo por enlace
  const joinNameModal = document.getElementById("join-name-modal");
  const joinNameForm = document.getElementById("join-name-form");
  const joinNameInput = document.getElementById("join-name-input");

  // Tabs móviles / sidebar
  const chatTabBtn = document.getElementById("tab-chat-btn");
  const peopleTabBtn = document.getElementById("tab-people-btn");
  const chatPanel = document.getElementById("chat-panel");
  const peoplePanel = document.getElementById("people-panel");

  let selfParticipantId = null;
  let isHost = false;
  let currentMode = "stream";
  let currentParticipants = [];

  // Socket.IO (autoConnect: false para evitar perder el evento 'connect' antes de registrar listeners)
  const socket = window.io({
    autoConnect: false,
    transports: ["websocket", "polling"],
    reconnection: true,
    reconnectionAttempts: 10,
  });

  const chat = new ChatController({
    messagesEl: document.getElementById("chat-messages"),
    formEl: document.getElementById("chat-form"),
    inputEl: document.getElementById("chat-input"),
    badgeEl: document.getElementById("chat-unread-badge"),
    onSend: (text) => socket.emit("chat_message", { text }),
  });

  const webrtc = new WebRTCManager({
    socket,
    onRemoteStream: (stream) => {
      if (!streamVideo) return;
      streamVideo.srcObject = stream;
      streamVideo.muted = false; // El participante escucha el audio transmitido
      streamVideo.classList.remove("hidden");
      streamPlaceholder?.classList.add("hidden");
      streamVideo.play().catch(() => {
        unmuteOverlayBtn?.classList.remove("hidden");
      });
    },
    onRemoteEnded: () => {
      if (!isHost && streamVideo) {
        streamVideo.srcObject = null;
        streamVideo.classList.add("hidden");
        streamPlaceholder?.classList.remove("hidden");
        unmuteOverlayBtn?.classList.add("hidden");
      }
    },
    onConnectionStateChange: (_peerId, state) => {
      if (state === "connected") {
        setStreamPill("En vivo · WebRTC P2P", "live");
      } else if (state === "failed" || state === "disconnected") {
        setStreamPill("Reconectando P2P...", "warn");
      }
    },
  });

  await webrtc.loadIceConfig();

  const voiceJoinBtn = document.getElementById("voice-join-btn");
  const voiceMuteBtn = document.getElementById("voice-mute-btn");
  const voiceLeaveBtn = document.getElementById("voice-leave-btn");
  const voiceResumeBtn = document.getElementById("voice-resume-btn");
  const voiceStatusDot = document.getElementById("voice-status-dot");
  const voiceStatusText = document.getElementById("voice-status-text");

  const voiceChat = new VoiceChatManager({
    socket,
    audioContainerEl: document.getElementById("voice-audio-container"),
    onStateChange: ({ inVoice, muted }) => {
      if (!inVoice) {
        voiceJoinBtn?.classList.remove("hidden");
        voiceMuteBtn?.classList.add("hidden");
        voiceLeaveBtn?.classList.add("hidden");
        voiceResumeBtn?.classList.add("hidden");
        if (voiceStatusDot) voiceStatusDot.className = "voice-dot";
        if (voiceStatusText) voiceStatusText.textContent = "Chat de voz";
      } else {
        voiceJoinBtn?.classList.add("hidden");
        voiceMuteBtn?.classList.remove("hidden");
        voiceLeaveBtn?.classList.remove("hidden");
        if (voiceMuteBtn) voiceMuteBtn.textContent = muted ? "Activar mic" : "Silenciar";
        if (voiceStatusDot) voiceStatusDot.className = `voice-dot ${muted ? "muted" : "active"}`;
        if (voiceStatusText) voiceStatusText.textContent = muted ? "Mic silenciado" : "En voz";
      }
    },
    onAudioBlocked: () => {
      voiceResumeBtn?.classList.remove("hidden");
    },
  });
  voiceChat.setIceServers(webrtc.iceServers);

  const mediaCapture = new MediaCaptureManager({
    onWarning: (msg) => showToast(msg, "warn", 5500),
    onStopped: () => {
      webrtc.setLocalStream(null);
      webrtc.closeAll();
      if (streamVideo) {
        streamVideo.srcObject = null;
        streamVideo.classList.add("hidden");
      }
      streamPlaceholder?.classList.remove("hidden");
      stopShareBtn?.classList.add("hidden");
      openShareModalBtn?.classList.remove("hidden");
      setStreamPill("Sin transmisión", "idle");
      if (isHost) {
        socket.emit("stream_stopped");
      }
    },
  });

  const syncedPlayer = new SyncedPlayerManager({
    ytContainerId: "yt-player-container",
    html5VideoId: "html5-sync-video",
    onHostAction: (payload) => {
      if (isHost) socket.emit("sync_control", payload);
    },
    onAutoplayBlocked: () => {
      autoplayOverlayBtn?.classList.remove("hidden");
    },
  });

  function setConnectionStatus(label, stateClass) {
    if (connText) connText.textContent = label;
    if (connIndicator) {
      connIndicator.className = `status-dot status-${stateClass}`;
    }
  }

  function setStreamPill(label, state) {
    if (!streamStatusPill) return;
    streamStatusPill.textContent = label;
    streamStatusPill.className = `stream-pill stream-pill-${state}`;
  }

  function applyModeUI(mode) {
    currentMode = mode;
    if (mode === "stream") {
      streamStage?.classList.remove("hidden");
      syncStage?.classList.add("hidden");
      syncUrlPanel?.classList.add("hidden");
      modeStreamBtn?.classList.add("active");
      modeSyncBtn?.classList.remove("active");
      if (isHost) {
        openShareModalBtn?.classList.remove("hidden");
      }
    } else {
      streamStage?.classList.add("hidden");
      syncStage?.classList.remove("hidden");
      if (isHost) {
        syncUrlPanel?.classList.remove("hidden");
      }
      modeStreamBtn?.classList.remove("active");
      modeSyncBtn?.classList.add("active");
    }
  }

  function renderParticipants(participants, hostId) {
    currentParticipants = participants || [];
    if (participantsCountEl) {
      participantsCountEl.textContent = String(currentParticipants.length);
    }
    if (!participantsListEl) return;

    participantsListEl.innerHTML = currentParticipants
      .map((p) => {
        const isSelf = p.participant_id === selfParticipantId;
        const hostTag = p.participant_id === hostId ? `<span class="tag-host">Anfitrión</span>` : "";
        const selfTag = isSelf ? `<span class="tag-you">Tú</span>` : "";
        const voiceTag = p.voice_active
          ? `<span class="voice-tag ${p.voice_muted ? "muted" : ""}">${p.voice_muted ? "Silenciado" : "En voz"}</span>`
          : "";
        const transferBtn =
          isHost && !isSelf
            ? `<button class="btn btn-outline btn-xs" type="button" data-transfer-host="${escapeHtml(p.participant_id)}">Dar anfitrión</button>`
            : "";
        return `
          <li class="participant-item">
            <div class="avatar">${escapeHtml(getInitials(p.username))}</div>
            <div class="participant-info">
              <div class="participant-name">${escapeHtml(p.username)} ${selfTag} ${voiceTag}</div>
              <div class="participant-meta">${hostTag || "<span>Participante</span>"}</div>
            </div>
            ${transferBtn}
            <span class="presence-dot"></span>
          </li>
        `;
      })
      .join("");
  }

  participantsListEl?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-transfer-host]");
    if (!btn || !isHost) return;
    const targetId = btn.getAttribute("data-transfer-host");
    if (targetId) {
      socket.emit("transfer_host", { target_id: targetId });
    }
  });

  // Solicitar nombre si entró directo por enlace y no tiene nombre guardado
  function getOrAskUsername() {
    const saved = (localStorage.getItem(USERNAME_KEY) || "").trim();
    if (saved) return Promise.resolve(saved);

    return new Promise((resolve) => {
      joinNameModal?.classList.remove("hidden");
      joinNameInput?.focus();
      joinNameForm?.addEventListener(
        "submit",
        (e) => {
          e.preventDefault();
          const name = (joinNameInput?.value || "").trim() || "Invitado";
          localStorage.setItem(USERNAME_KEY, name);
          joinNameModal?.classList.add("hidden");
          resolve(name);
        },
        { once: true }
      );
    });
  }

  async function joinRoomSession() {
    const username = await getOrAskUsername();
    const savedToken = sessionStorage.getItem(tokenKey) || "";
    socket.emit("join_room", {
      code: roomCode,
      username,
      client_token: savedToken,
    });
  }

  // Eventos Socket.IO
  socket.on("connect", () => {
    setConnectionStatus("Conectado", "online");
    joinRoomSession();
  });

  socket.on("disconnect", () => {
    setConnectionStatus("Desconectado · Reintentando...", "offline");
  });

  socket.on("room_joined", async (data) => {
    selfParticipantId = data.participant_id;
    isHost = Boolean(data.is_host);
    sessionStorage.setItem(tokenKey, data.client_token);

    chat.setSelfId(selfParticipantId);
    voiceChat.setSelfId(selfParticipantId);
    webrtc.setRole(isHost);
    syncedPlayer.setRole(isHost);

    if (roomNameEl) roomNameEl.textContent = data.room.name;
    if (roomCodeBadge) roomCodeBadge.textContent = data.room.code;

    if (roleBadge) {
      roleBadge.textContent = isHost ? "Anfitrión" : "Participante";
      roleBadge.className = `role-badge ${isHost ? "role-host" : "role-guest"}`;
    }

    if (isHost) {
      hostControlsBar?.classList.remove("hidden");
    } else {
      hostControlsBar?.classList.add("hidden");
    }

    renderParticipants(data.room.participants, data.room.host_id);
    applyModeUI(data.room.mode || "stream");

    if (data.room.mode === "sync" && data.room.sync_state?.provider) {
      syncEmpty?.classList.add("hidden");
      await syncedPlayer.applySyncState(data.room.sync_state, { isInitial: true });
    }

    if (!isHost && data.room.is_streaming) {
      setStreamPill(`Conectando a ${data.room.host_name || "anfitrión"}...`, "warn");
      socket.emit("webrtc_request_offer");
    }
  });

  socket.on("participants_updated", (data) => {
    renderParticipants(data.participants, data.host_id);
    // Si el anfitrión está compartiendo y entró un participante nuevo, enviarle oferta
    if (isHost && mediaCapture.stream) {
      for (const p of data.participants) {
        if (p.participant_id !== selfParticipantId && !webrtc.peers.has(p.participant_id)) {
          webrtc.sendOfferTo(p.participant_id);
        }
      }
    }
  });

  socket.on("participant_left", (data) => {
    if (data?.participant_id) {
      webrtc.closePeer(data.participant_id);
    }
  });

  socket.on("mode_changed", (data) => {
    applyModeUI(data.mode);
  });

  socket.on("host_changed", (data) => {
    isHost = data?.new_host_id === selfParticipantId;
    webrtc.setRole(isHost);
    syncedPlayer.setRole(isHost);
    if (roleBadge) {
      roleBadge.textContent = isHost ? "Anfitrión" : "Participante";
      roleBadge.className = `role-badge ${isHost ? "role-host" : "role-guest"}`;
    }
    if (isHost) {
      hostControlsBar?.classList.remove("hidden");
      applyModeUI(currentMode);
      showToast("Ahora eres el anfitrión de la sala.", "success");
    } else {
      hostControlsBar?.classList.add("hidden");
      syncUrlPanel?.classList.add("hidden");
      mediaCapture.stopCapture(false);
    }
  });

  socket.on("stream_started", (data) => {
    applyModeUI("stream");
    setStreamPill(
      `En vivo · ${data.host_name} ${data.has_audio ? "(con audio)" : "(sin audio)"}`,
      "live"
    );
    if (!isHost) {
      socket.emit("webrtc_request_offer");
    }
  });

  socket.on("stream_stopped", (data) => {
    setStreamPill("Sin transmisión", "idle");
    if (!isHost) {
      webrtc.closeAll();
      if (data?.reason) showToast(data.reason, "info");
    }
  });

  socket.on("webrtc_request_offer", (data) => {
    if (isHost && mediaCapture.stream && data?.participant_id) {
      webrtc.sendOfferTo(data.participant_id);
    }
  });

  socket.on("webrtc_offer", (data) => {
    if (!isHost && data?.from_id && data?.offer) {
      webrtc.handleOffer(data.from_id, data.offer);
    }
  });

  socket.on("webrtc_answer", (data) => {
    if (isHost && data?.from_id && data?.answer) {
      webrtc.handleAnswer(data.from_id, data.answer);
    }
  });

  socket.on("webrtc_ice_candidate", (data) => {
    if (data?.from_id && data?.candidate) {
      webrtc.handleIceCandidate(data.from_id, data.candidate);
    }
  });

  socket.on("sync_update", async (data) => {
    applyModeUI("sync");
    syncEmpty?.classList.add("hidden");
    await syncedPlayer.applySyncState(data.sync_state);
  });

  socket.on("chat_message", (msg) => {
    const isChatVisible = !chatPanel?.classList.contains("mobile-hidden");
    chat.appendMessage(msg, { isChatVisible });
  });

  // Eventos WebRTC de Chat de Voz
  socket.on("voice_peer_left", (data) => {
    if (data?.participant_id) {
      voiceChat.closePeer(data.participant_id);
    }
  });

  socket.on("voice_offer", (data) => {
    if (data?.from_id && data?.offer) {
      voiceChat.handleOffer(data.from_id, data.offer);
    }
  });

  socket.on("voice_answer", (data) => {
    if (data?.from_id && data?.answer) {
      voiceChat.handleAnswer(data.from_id, data.answer);
    }
  });

  socket.on("voice_ice_candidate", (data) => {
    if (data?.from_id && data?.candidate) {
      voiceChat.handleIceCandidate(data.from_id, data.candidate);
    }
  });

  voiceJoinBtn?.addEventListener("click", async () => {
    try {
      await voiceChat.joinVoice(currentParticipants);
      showToast("Te uniste al chat de voz.", "success");
    } catch (err) {
      showToast(err.message, "warn", 4500);
    }
  });

  voiceMuteBtn?.addEventListener("click", () => {
    voiceChat.toggleMute();
  });

  voiceLeaveBtn?.addEventListener("click", () => {
    voiceChat.leaveVoice(true);
    showToast("Saliste del chat de voz.", "info");
  });

  voiceResumeBtn?.addEventListener("click", () => {
    voiceChat.resumeBlockedAudio();
    voiceResumeBtn.classList.add("hidden");
  });

  socket.on("room_error", (err) => {
    showToast(err?.message || "Ocurrió un error en la sala.", "error");
    if (err?.error === "JOIN_FAILED") {
      setTimeout(() => {
        window.location.href = "/";
      }, 2200);
    }
  });

  // Acciones UI
  copyInviteBtn?.addEventListener("click", async () => {
    let baseOrigin = window.location.origin;
    if (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") {
      try {
        const res = await fetch("/api/network-info");
        if (res.ok) {
          const info = await res.json();
          if (info.lan_ip && info.lan_ip !== "127.0.0.1") {
            const portPart = window.location.port ? `:${window.location.port}` : "";
            baseOrigin = `${window.location.protocol}//${info.lan_ip}${portPart}`;
          }
        }
      } catch {
        // Fallback a origin actual
      }
    }
    const url = `${baseOrigin}/room/${roomCode}`;
    const ok = await copyToClipboard(url);
    showToast(ok ? `Enlace copiado: ${url}` : `Comparte este enlace: ${url}`, ok ? "success" : "info");
  });

  leaveRoomBtn?.addEventListener("click", () => {
    mediaCapture.stopCapture(false);
    webrtc.closeAll();
    voiceChat.leaveVoice(false);
    socket.emit("leave_room");
    window.location.href = "/";
  });

  modeStreamBtn?.addEventListener("click", () => {
    if (!isHost) return;
    socket.emit("set_mode", { mode: "stream" });
  });

  modeSyncBtn?.addEventListener("click", () => {
    if (!isHost) return;
    socket.emit("set_mode", { mode: "sync" });
  });

  openShareModalBtn?.addEventListener("click", () => {
    shareModal?.classList.remove("hidden");
  });

  closeShareModalBtn?.addEventListener("click", () => {
    shareModal?.classList.add("hidden");
  });

  confirmStartShareBtn?.addEventListener("click", async () => {
    shareModal?.classList.add("hidden");
    try {
      const { stream, hasAudio, label } = await mediaCapture.startCapture();
      webrtc.setLocalStream(stream);

      // Vista previa local SIEMPRE silenciada para evitar eco/doble audio al anfitrión
      if (streamVideo) {
        streamVideo.srcObject = stream;
        streamVideo.muted = true;
        streamVideo.classList.remove("hidden");
        streamVideo.play().catch(() => {});
      }
      streamPlaceholder?.classList.add("hidden");
      openShareModalBtn?.classList.add("hidden");
      stopShareBtn?.classList.remove("hidden");

      setStreamPill(`Transmitiendo (${hasAudio ? "con audio" : "sin audio"})`, "live");
      socket.emit("stream_started", { label, has_audio: hasAudio });

      // Enviar ofertas WebRTC a todos los participantes conectados
      for (const p of currentParticipants) {
        if (p.participant_id !== selfParticipantId) {
          webrtc.sendOfferTo(p.participant_id);
        }
      }
      showToast("La transmisión se inició correctamente.", "success");
    } catch (err) {
      showToast(err.message, "warn", 4500);
    }
  });

  stopShareBtn?.addEventListener("click", () => {
    mediaCapture.stopCapture(true);
  });

  unmuteOverlayBtn?.addEventListener("click", () => {
    if (!streamVideo) return;
    streamVideo.muted = false;
    streamVideo.play().catch(() => {});
    unmuteOverlayBtn.classList.add("hidden");
  });

  autoplayOverlayBtn?.addEventListener("click", async () => {
    try {
      await syncedPlayer.manualResume();
      autoplayOverlayBtn.classList.add("hidden");
    } catch {
      showToast("Haz clic directamente en el reproductor para iniciar.", "info");
    }
  });

  // Cargar URL en modo Reproductor Sincronizado (Híbrido)
  syncLoadBtn?.addEventListener("click", async () => {
    const url = (syncUrlInput?.value || "").trim();
    if (!url) {
      showToast("Pega una URL de YouTube o de un archivo MP4.", "warn");
      return;
    }
    try {
      const res = await fetch("/api/providers/detect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const info = await res.json();
      if (!info.supported) {
        if (syncDetectHint) {
          syncDetectHint.textContent = info.reason;
          syncDetectHint.classList.remove("hidden");
        }
        showToast("Fuente no incrustable. Usa 'Compartir pestaña / pantalla'.", "warn", 5000);
        return;
      }
      syncDetectHint?.classList.add("hidden");
      socket.emit("sync_control", { action: "load", source_url: url });
    } catch {
      showToast("Error al analizar la URL.", "error");
    }
  });

  syncPlayBtn?.addEventListener("click", () => {
    socket.emit("sync_control", { action: "play", current_time: syncedPlayer.getCurrentTime() });
  });
  syncPauseBtn?.addEventListener("click", () => {
    socket.emit("sync_control", { action: "pause", current_time: syncedPlayer.getCurrentTime() });
  });
  syncSeekBackBtn?.addEventListener("click", () => {
    const t = Math.max(0, syncedPlayer.getCurrentTime() - 10);
    socket.emit("sync_control", { action: "seek", current_time: t });
  });
  syncSeekFwdBtn?.addEventListener("click", () => {
    const t = syncedPlayer.getCurrentTime() + 10;
    socket.emit("sync_control", { action: "seek", current_time: t });
  });

  // Tabs Chat / Participantes
  chatTabBtn?.addEventListener("click", () => {
    chatTabBtn.classList.add("active");
    peopleTabBtn?.classList.remove("active");
    chatPanel?.classList.remove("hidden", "mobile-hidden");
    peoplePanel?.classList.add("hidden");
    chat.resetUnread();
  });

  peopleTabBtn?.addEventListener("click", () => {
    peopleTabBtn.classList.add("active");
    chatTabBtn?.classList.remove("active");
    peoplePanel?.classList.remove("hidden");
    chatPanel?.classList.add("hidden", "mobile-hidden");
  });

  // Conectar una vez registrados todos los listeners y cargada la configuración ICE
  socket.connect();
});
