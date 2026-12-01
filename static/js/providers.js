/**
 * Adaptadores de reproductores sincronizados (Modo 2: YouTube IFrame API + HTML5 Video).
 */
export class SyncedPlayerManager {
  constructor({ ytContainerId, html5VideoId, onHostAction, onAutoplayBlocked }) {
    this.ytContainerId = ytContainerId;
    this.html5Video = document.getElementById(html5VideoId);
    this.onHostAction = onHostAction || (() => {});
    this.onAutoplayBlocked = onAutoplayBlocked || (() => {});

    this.isHost = false;
    this.provider = null; // "youtube" | "html5" | null
    this.ytPlayer = null;
    this.ytReadyPromise = null;
    this.isApplyingRemote = false;
    this.currentVideoId = "";
    this.currentSourceUrl = "";

    this._bindHtml5Events();
  }

  setRole(isHost) {
    this.isHost = Boolean(isHost);
    if (this.html5Video) {
      this.html5Video.controls = this.isHost;
    }
  }

  _bindHtml5Events() {
    if (!this.html5Video) return;

    this.html5Video.addEventListener("play", () => {
      if (!this.isHost || this.isApplyingRemote || this.provider !== "html5") return;
      this.onHostAction({ action: "play", current_time: this.html5Video.currentTime });
    });

    this.html5Video.addEventListener("pause", () => {
      if (!this.isHost || this.isApplyingRemote || this.provider !== "html5") return;
      this.onHostAction({ action: "pause", current_time: this.html5Video.currentTime });
    });

    this.html5Video.addEventListener("seeked", () => {
      if (!this.isHost || this.isApplyingRemote || this.provider !== "html5") return;
      this.onHostAction({ action: "seek", current_time: this.html5Video.currentTime });
    });
  }

  _ensureYouTubeAPI() {
    if (window.YT && window.YT.Player) {
      return Promise.resolve();
    }
    if (this.ytReadyPromise) return this.ytReadyPromise;

    this.ytReadyPromise = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (typeof prev === "function") prev();
        resolve();
      };
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      document.head.appendChild(tag);
    });
    return this.ytReadyPromise;
  }

  async applySyncState(syncState, { isInitial = false } = {}) {
    if (!syncState || !syncState.provider) return;

    const ytEl = document.getElementById(this.ytContainerId);
    this.provider = syncState.provider;

    if (syncState.provider === "youtube") {
      if (this.html5Video) {
        this.html5Video.pause();
        this.html5Video.classList.add("hidden");
      }
      if (ytEl) ytEl.classList.remove("hidden");

      await this._ensureYouTubeAPI();

      if (!this.ytPlayer || this.currentVideoId !== syncState.video_id || isInitial) {
        this.currentVideoId = syncState.video_id;
        await this._createOrLoadYouTube(syncState);
      } else {
        this._syncYouTubePlayback(syncState);
      }
    } else if (syncState.provider === "html5") {
      if (ytEl) ytEl.classList.add("hidden");
      if (this.ytPlayer && typeof this.ytPlayer.pauseVideo === "function") {
        try {
          this.ytPlayer.pauseVideo();
        } catch {
          // ignore
        }
      }
      if (!this.html5Video) return;
      this.html5Video.classList.remove("hidden");

      if (this.currentSourceUrl !== syncState.source_url) {
        this.currentSourceUrl = syncState.source_url;
        this.html5Video.src = syncState.source_url;
      }

      this.isApplyingRemote = true;
      const targetTime = Number(syncState.current_time || 0);
      if (Math.abs(this.html5Video.currentTime - targetTime) > 1.5) {
        this.html5Video.currentTime = targetTime;
      }
      if (syncState.playing) {
        try {
          await this.html5Video.play();
        } catch {
          this.onAutoplayBlocked();
        }
      } else {
        this.html5Video.pause();
      }
      setTimeout(() => {
        this.isApplyingRemote = false;
      }, 250);
    }
  }

  _createOrLoadYouTube(syncState) {
    return new Promise((resolve) => {
      if (this.ytPlayer && typeof this.ytPlayer.loadVideoById === "function") {
        this.isApplyingRemote = true;
        this.ytPlayer.loadVideoById({
          videoId: syncState.video_id,
          startSeconds: Number(syncState.current_time || 0),
        });
        if (!syncState.playing) {
          setTimeout(() => {
            try {
              this.ytPlayer.pauseVideo();
            } catch {
              // ignore
            }
          }, 350);
        }
        setTimeout(() => {
          this.isApplyingRemote = false;
          resolve();
        }, 450);
        return;
      }

      this.ytPlayer = new window.YT.Player(this.ytContainerId, {
        videoId: syncState.video_id,
        playerVars: {
          autoplay: syncState.playing ? 1 : 0,
          controls: 1,
          rel: 0,
          modestbranding: 1,
          start: Math.floor(Number(syncState.current_time || 0)),
        },
        events: {
          onReady: () => {
            this._syncYouTubePlayback(syncState);
            resolve();
          },
          onStateChange: (event) => {
            if (!this.isHost || this.isApplyingRemote || this.provider !== "youtube") return;
            const t = this.ytPlayer.getCurrentTime ? this.ytPlayer.getCurrentTime() : 0;
            if (event.data === window.YT.PlayerState.PLAYING) {
              this.onHostAction({ action: "play", current_time: t });
            } else if (event.data === window.YT.PlayerState.PAUSED) {
              this.onHostAction({ action: "pause", current_time: t });
            }
          },
        },
      });
    });
  }

  _syncYouTubePlayback(syncState) {
    if (!this.ytPlayer || typeof this.ytPlayer.getCurrentTime !== "function") return;
    this.isApplyingRemote = true;
    try {
      const current = this.ytPlayer.getCurrentTime();
      const target = Number(syncState.current_time || 0);
      if (Math.abs(current - target) > 1.5) {
        this.ytPlayer.seekTo(target, true);
      }
      if (syncState.playing) {
        this.ytPlayer.playVideo();
      } else {
        this.ytPlayer.pauseVideo();
      }
    } catch {
      // ignore
    }
    setTimeout(() => {
      this.isApplyingRemote = false;
    }, 350);
  }

  getCurrentTime() {
    if (this.provider === "youtube" && this.ytPlayer && typeof this.ytPlayer.getCurrentTime === "function") {
      return this.ytPlayer.getCurrentTime();
    }
    if (this.provider === "html5" && this.html5Video) {
      return this.html5Video.currentTime || 0;
    }
    return 0;
  }

  async manualResume() {
    if (this.provider === "html5" && this.html5Video) {
      await this.html5Video.play();
    } else if (this.provider === "youtube" && this.ytPlayer) {
      this.ytPlayer.playVideo();
    }
  }
}
