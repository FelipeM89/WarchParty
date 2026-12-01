/**
 * Gestor de Chat de Voz P2P (WebRTC Mesh independiente del stream de video).
 * Usa echoCancellation/noiseSuppression/autoGainControl para evitar eco con el video.
 */
export class VoiceChatManager {
  constructor({ socket, audioContainerEl, onStateChange, onAudioBlocked }) {
    this.socket = socket;
    this.audioContainerEl = audioContainerEl;
    this.onStateChange = onStateChange || (() => {});
    this.onAudioBlocked = onAudioBlocked || (() => {});

    this.iceServers = [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
    ];
    this.localStream = null;
    this.inVoice = false;
    this.muted = false;
    this.selfId = null;
    this.peers = new Map(); // peerId -> { pc, pendingCandidates, audioEl }
  }

  setIceServers(iceServers) {
    if (Array.isArray(iceServers) && iceServers.length > 0) {
      this.iceServers = iceServers;
    }
  }

  setSelfId(participantId) {
    this.selfId = participantId;
  }

  async joinVoice(existingParticipants = []) {
    if (this.inVoice) return;

    if (!window.isSecureContext) {
      throw new Error(
        "Para activar el micrófono debes abrir la sala en http://localhost:5000 o por HTTPS."
      );
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Tu navegador no soporta acceso al micrófono (getUserMedia).");
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (err) {
      if (err && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")) {
        throw new Error("Permiso de micrófono denegado en el navegador.");
      }
      if (err && err.name === "NotFoundError") {
        throw new Error("No se detectó ningún micrófono conectado.");
      }
      throw new Error(`No se pudo iniciar el micrófono: ${err?.message || "error desconocido"}`);
    }

    this.localStream = stream;
    this.inVoice = true;
    this.muted = false;
    this.socket.emit("voice_join");
    this.onStateChange({ inVoice: true, muted: false });

    // El participante que entra al canal de voz envía ofertas a quienes ya estaban activos
    for (const p of existingParticipants) {
      if (p.participant_id !== this.selfId && p.voice_active) {
        await this.sendOfferTo(p.participant_id);
      }
    }
  }

  toggleMute() {
    if (!this.inVoice || !this.localStream) return this.muted;
    this.muted = !this.muted;
    this.localStream.getAudioTracks().forEach((t) => {
      t.enabled = !this.muted;
    });
    this.socket.emit("voice_mute_toggle", { muted: this.muted });
    this.onStateChange({ inVoice: true, muted: this.muted });
    return this.muted;
  }

  leaveVoice(notify = true) {
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      this.localStream = null;
    }

    for (const peerId of Array.from(this.peers.keys())) {
      this.closePeer(peerId);
    }

    const wasInVoice = this.inVoice;
    this.inVoice = false;
    this.muted = false;
    if (notify && wasInVoice) {
      this.socket.emit("voice_leave");
    }
    this.onStateChange({ inVoice: false, muted: false });
  }

  _createPeer(peerId) {
    this.closePeer(peerId);

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const entry = {
      pc,
      pendingCandidates: [],
      audioEl: null,
    };

    if (this.localStream) {
      this.localStream.getAudioTracks().forEach((track) => {
        pc.addTrack(track, this.localStream);
      });
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.socket.emit("voice_ice_candidate", {
          target_id: peerId,
          candidate: event.candidate,
        });
      }
    };

    pc.ontrack = (event) => {
      const remoteStream =
        event.streams && event.streams[0]
          ? event.streams[0]
          : new MediaStream([event.track]);

      if (!entry.audioEl) {
        const audio = document.createElement("audio");
        audio.autoplay = true;
        audio.playsInline = true;
        audio.dataset.peerId = peerId;
        this.audioContainerEl?.appendChild(audio);
        entry.audioEl = audio;
      }
      entry.audioEl.srcObject = remoteStream;
      entry.audioEl.play().catch(() => {
        this.onAudioBlocked();
      });
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "closed" || pc.connectionState === "failed") {
        this.closePeer(peerId);
      }
    };

    this.peers.set(peerId, entry);
    return entry;
  }

  async sendOfferTo(peerId) {
    if (!this.inVoice || !this.localStream) return;
    const entry = this._createPeer(peerId);
    try {
      const offer = await entry.pc.createOffer();
      await entry.pc.setLocalDescription(offer);
      this.socket.emit("voice_offer", {
        target_id: peerId,
        offer: entry.pc.localDescription,
      });
    } catch (err) {
      console.error("Error creando oferta de voz:", err);
    }
  }

  async handleOffer(fromId, offer) {
    if (!this.inVoice) return;
    const entry = this._createPeer(fromId);
    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(offer));
      await this._flushCandidates(entry);
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      this.socket.emit("voice_answer", {
        target_id: fromId,
        answer: entry.pc.localDescription,
      });
    } catch (err) {
      console.error("Error procesando oferta de voz:", err);
    }
  }

  async handleAnswer(fromId, answer) {
    const entry = this.peers.get(fromId);
    if (!entry) return;
    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(answer));
      await this._flushCandidates(entry);
    } catch (err) {
      console.error("Error procesando respuesta de voz:", err);
    }
  }

  async handleIceCandidate(fromId, candidate) {
    const entry = this.peers.get(fromId);
    if (!entry || !candidate) return;
    const ice = new RTCIceCandidate(candidate);
    if (entry.pc.remoteDescription && entry.pc.remoteDescription.type) {
      try {
        await entry.pc.addIceCandidate(ice);
      } catch {
        // ignore
      }
    } else {
      entry.pendingCandidates.push(ice);
    }
  }

  async _flushCandidates(entry) {
    while (entry.pendingCandidates.length > 0) {
      const ice = entry.pendingCandidates.shift();
      try {
        await entry.pc.addIceCandidate(ice);
      } catch {
        // ignore
      }
    }
  }

  closePeer(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    try {
      entry.pc.onicecandidate = null;
      entry.pc.ontrack = null;
      entry.pc.onconnectionstatechange = null;
      entry.pc.close();
    } catch {
      // ignore
    }
    if (entry.audioEl) {
      entry.audioEl.srcObject = null;
      entry.audioEl.remove();
    }
    this.peers.delete(peerId);
  }

  resumeBlockedAudio() {
    this.peers.forEach((entry) => {
      if (entry.audioEl) {
        entry.audioEl.play().catch(() => {});
      }
    });
  }
}
