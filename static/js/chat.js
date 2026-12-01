/**
 * Controlador de Chat en tiempo real con protección XSS y contador de no leídos.
 */
import { escapeHtml, formatIsoTime } from "./utils.js";

export class ChatController {
  constructor({ messagesEl, formEl, inputEl, badgeEl, onSend }) {
    this.messagesEl = messagesEl;
    this.formEl = formEl;
    this.inputEl = inputEl;
    this.badgeEl = badgeEl;
    this.onSend = onSend || (() => {});
    this.selfId = null;
    this.unreadCount = 0;

    this._bindEvents();
  }

  setSelfId(participantId) {
    this.selfId = participantId;
  }

  _bindEvents() {
    this.formEl?.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = (this.inputEl?.value || "").trim();
      if (!text) return;
      this.onSend(text);
      this.inputEl.value = "";
    });
  }

  resetUnread() {
    this.unreadCount = 0;
    if (this.badgeEl) {
      this.badgeEl.textContent = "0";
      this.badgeEl.classList.add("hidden");
    }
  }

  appendMessage(msg, { isChatVisible = true } = {}) {
    if (!this.messagesEl || !msg) return;

    const item = document.createElement("div");

    if (msg.type === "system") {
      item.className = `chat-msg chat-msg-system chat-level-${msg.level || "info"}`;
      item.innerHTML = `
        <span class="chat-system-text">${escapeHtml(msg.text)}</span>
        <span class="chat-time">${escapeHtml(formatIsoTime(msg.timestamp))}</span>
      `;
    } else {
      const isOwn = this.selfId && msg.participant_id === this.selfId;
      item.className = `chat-msg ${isOwn ? "chat-msg-own" : "chat-msg-remote"}`;
      // msg.text ya viene escapado desde el servidor, pero volvemos a usar textContent para el cuerpo
      const meta = document.createElement("div");
      meta.className = "chat-meta";
      meta.innerHTML = `
        <span class="chat-author">${isOwn ? "Tú" : escapeHtml(msg.username)}</span>
        <span class="chat-time">${escapeHtml(formatIsoTime(msg.timestamp))}</span>
      `;
      const body = document.createElement("div");
      body.className = "chat-bubble";
      // Decodificar entidades HTML seguras solo si vamos a usar textContent, o insertar textContent plano:
      const tmp = document.createElement("textarea");
      tmp.innerHTML = msg.text;
      body.textContent = tmp.value;

      item.appendChild(meta);
      item.appendChild(body);

      if (!isOwn && !isChatVisible && this.badgeEl) {
        this.unreadCount += 1;
        this.badgeEl.textContent = String(this.unreadCount);
        this.badgeEl.classList.remove("hidden");
      }
    }

    this.messagesEl.appendChild(item);
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }
}
