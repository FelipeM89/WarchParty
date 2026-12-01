/**
 * Gestor WebRTC P2P:
 * - El anfitrión crea una RTCPeerConnection hacia cada participante para enviar su MediaStream.
 * - El participante crea una RTCPeerConnection hacia el anfitrión para recibir video y audio.
 * - Incluye cola de ICE candidates y recuperación automática ante desconexiones transitorias.
 */
export class WebRTCManager {
  constructor({ socket, onRemoteStream, onRemoteEnded, onConnectionStateChange }) {
    this.socket = socket;
    this.onRemoteStream = onRemoteStream || (() => {});
    this.onRemoteEnded = onRemoteEnded || (() => {});
    this.onConnectionStateChange = onConnectionStateChange || (() => {});

    this.iceServers = [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
    ];
    this.peers = new Map(); // peerId -> { pc, pendingCandidates, remoteStream }
    this.localStream = null;
    this.isHost = false;
  }

  async loadIceConfig() {
    try {
      const res = await fetch("/api/config/ice");
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          this.iceServers = data.iceServers;
        }
      }
    } catch {
      // Mantiene STUN por defecto
    }
  }

  setRole(isHost) {
    this.isHost = Boolean(isHost);
  }

  setLocalStream(stream) {
    this.localStream = stream;
  }

  _createPeer(peerId) {
    this.closePeer(peerId);

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const entry = {
      pc,
      pendingCandidates: [],
      remoteStream: new MediaStream(),
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.socket.emit("webrtc_ice_candidate", {
          target_id: peerId,
          candidate: event.candidate,
        });
      }
    };

    pc.ontrack = (event) => {
      if (event.streams && event.streams[0]) {
        this.onRemoteStream(event.streams[0], peerId);
      } else {
        entry.remoteStream.addTrack(event.track);
        this.onRemoteStream(entry.remoteStream, peerId);
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      this.onConnectionStateChange(peerId, state);
      if (state === "failed") {
        // Intentar recuperación automática si somos anfitrión
        if (this.isHost && this.localStream) {
          this.sendOfferTo(peerId, { iceRestart: true });
        } else if (!this.isHost) {
          this.socket.emit("webrtc_request_offer");
        }
      } else if (state === "closed") {
        this.onRemoteEnded(peerId);
      }
    };

    this.peers.set(peerId, entry);
    return entry;
  }

  async sendOfferTo(participantId, { iceRestart = false } = {}) {
    if (!this.localStream) return;

    let entry = this.peers.get(participantId);
    if (!entry || iceRestart) {
      entry = this._createPeer(participantId);
      this.localStream.getTracks().forEach((track) => {
        entry.pc.addTrack(track, this.localStream);
      });
    }

    try {
      const offer = await entry.pc.createOffer({ iceRestart });
      await entry.pc.setLocalDescription(offer);
      this.socket.emit("webrtc_offer", {
        target_id: participantId,
        offer: entry.pc.localDescription,
      });
    } catch (err) {
      console.error("Error creando oferta WebRTC:", err);
    }
  }

  async handleOffer(fromId, offer) {
    const entry = this._createPeer(fromId);
    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(offer));
      await this._flushCandidates(entry);
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      this.socket.emit("webrtc_answer", {
        target_id: fromId,
        answer: entry.pc.localDescription,
      });
    } catch (err) {
      console.error("Error manejando oferta WebRTC:", err);
    }
  }

  async handleAnswer(fromId, answer) {
    const entry = this.peers.get(fromId);
    if (!entry) return;
    try {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(answer));
      await this._flushCandidates(entry);
    } catch (err) {
      console.error("Error manejando respuesta WebRTC:", err);
    }
  }

  async handleIceCandidate(fromId, candidate) {
    const entry = this.peers.get(fromId);
    if (!entry || !candidate) return;
    const ice = new RTCIceCandidate(candidate);
    if (entry.pc.remoteDescription && entry.pc.remoteDescription.type) {
      try {
        await entry.pc.addIceCandidate(ice);
      } catch (err) {
        console.warn("ICE candidate descartado:", err);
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
    if (entry) {
      try {
        entry.pc.onicecandidate = null;
        entry.pc.ontrack = null;
        entry.pc.onconnectionstatechange = null;
        entry.pc.close();
      } catch {
        // ignore
      }
      this.peers.delete(peerId);
    }
  }

  closeAll() {
    for (const peerId of Array.from(this.peers.keys())) {
      this.closePeer(peerId);
    }
    this.onRemoteEnded(null);
  }
}
