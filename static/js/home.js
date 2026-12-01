/**
 * Lógica de la página de inicio: crear sala privada o unirse por código.
 */
import { showToast } from "./utils.js";

const USERNAME_KEY = "watchparty_username";

document.addEventListener("DOMContentLoaded", () => {
  const usernameInput = document.getElementById("username-input");
  const roomNameInput = document.getElementById("room-name-input");
  const createBtn = document.getElementById("create-room-btn");
  const joinForm = document.getElementById("join-room-form");
  const joinCodeInput = document.getElementById("join-code-input");
  const joinBtn = document.getElementById("join-room-btn");

  const savedName = localStorage.getItem(USERNAME_KEY) || "";
  if (savedName && usernameInput) {
    usernameInput.value = savedName;
  }

  function persistUsername() {
    const name = (usernameInput?.value || "").trim() || "Anfitrión";
    localStorage.setItem(USERNAME_KEY, name);
    return name;
  }

  createBtn?.addEventListener("click", async () => {
    const name = persistUsername();
    const roomName = (roomNameInput?.value || "").trim();
    createBtn.disabled = true;
    createBtn.textContent = "Creando sala...";

    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: roomName }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.mensaje || "No se pudo crear la sala.");
      }
      // Guardar host_token para reclamar rol de anfitrión al entrar
      sessionStorage.setItem(`wp_token_${data.code}`, data.host_token);
      localStorage.setItem(USERNAME_KEY, name);
      window.location.href = data.invite_path;
    } catch (err) {
      showToast(err.message || "Error al crear la sala.", "error");
      createBtn.disabled = false;
      createBtn.textContent = "Crear sala privada";
    }
  });

  joinForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawCode = (joinCodeInput?.value || "").trim().toUpperCase();
    if (!rawCode) {
      showToast("Ingresa un código de sala válido.", "warn");
      return;
    }
    // Permitir pegar el enlace completo o solo el código
    const code = rawCode.includes("/ROOM/")
      ? rawCode.split("/ROOM/").pop().split(/[?#]/)[0]
      : rawCode;

    persistUsername();
    joinBtn.disabled = true;
    joinBtn.textContent = "Verificando...";

    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
      if (!res.ok) {
        throw new Error("No encontramos ninguna sala activa con ese código.");
      }
      window.location.href = `/room/${encodeURIComponent(code)}`;
    } catch (err) {
      showToast(err.message, "error");
      joinBtn.disabled = false;
      joinBtn.textContent = "Entrar";
    }
  });
});
