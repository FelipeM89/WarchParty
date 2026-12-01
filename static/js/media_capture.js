/**
 * Captura de pestaña, ventana o pantalla mediante getDisplayMedia.
 * Configura audio sin procesamiento de voz para preservar la calidad de películas/música.
 */
export class MediaCaptureManager {
  constructor({ onStopped, onWarning } = {}) {
    this.stream = null;
    this.onStopped = onStopped || (() => {});
    this.onWarning = onWarning || (() => {});
  }

  static isSupported() {
    return Boolean(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  }

  async startCapture() {
    if (!window.isSecureContext) {
      throw new Error(
        "Para compartir pantalla debes abrir la sala en http://localhost:5000 (o por HTTPS). Edge/Chrome bloquean la captura en direcciones http://192.168.x.x."
      );
    }
    if (!MediaCaptureManager.isSupported()) {
      throw new Error(
        "Tu navegador no soporta captura de pantalla (getDisplayMedia). Usa Google Chrome o Microsoft Edge en computador."
      );
    }

    this.stopCapture(false);

    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 30, max: 60 },
        },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        preferCurrentTab: false,
        systemAudio: "include",
      });
    } catch (err) {
      if (err && (err.name === "NotAllowedError" || err.name === "AbortError")) {
        throw new Error("Compartición cancelada o permiso denegado en el navegador.");
      }
      throw new Error(`No se pudo iniciar la captura: ${err?.message || "error desconocido"}`);
    }

    const videoTrack = stream.getVideoTracks()[0];
    const audioTracks = stream.getAudioTracks();

    if (!videoTrack) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("No se detectó pista de video en la fuente seleccionada.");
    }

    if (audioTracks.length === 0) {
      this.onWarning(
        "Se inició sin audio. Si compartiste una ventana o pestaña sin marcar 'Compartir audio', los demás solo verán la imagen."
      );
    }

    videoTrack.addEventListener("ended", () => {
      this.stopCapture(true);
    });

    this.stream = stream;
    const settings = videoTrack.getSettings ? videoTrack.getSettings() : {};
    return {
      stream,
      hasAudio: audioTracks.length > 0,
      label: videoTrack.label || settings.displaySurface || "Pestaña / Pantalla",
    };
  }

  stopCapture(notify = true) {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      this.stream = null;
    }
    if (notify) {
      this.onStopped();
    }
  }
}
