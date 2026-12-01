# WatchParty — Plataforma Universal para Ver Videos en Tiempo Real

Aplicación web modular para ver videos juntos a distancia desde prácticamente cualquier sitio web accesible en el navegador, combinando **WebRTC Browser Streaming (`getDisplayMedia`)** como modo principal y **Reproductor Sincronizado (YouTube / MP4)** como modo híbrido.

---

## 1. Arquitectura Elegida y Comparativa Técnica

| Alternativa | Viabilidad | Costo en Servidor | Compatibilidad con Sitios | Decisión |
| :--- | :--- | :--- | :--- | :--- |
| **A. Reproducción sincronizada (IFrame/HTML5)** | Alta solo en YouTube / MP4 | Muy bajo (solo eventos) | Baja en sitios externos (bloquean `iframe` por CSP/`X-Frame-Options`) | **Modo 2 (secundario)** |
| **B. Compartir pestaña/pantalla con WebRTC (`getDisplayMedia`)** | Alta en Chrome / Edge escritorio | Muy bajo (video viaja P2P, Flask solo señaliza) | **Universal** para contenido visible en navegador (salvo DRM estricto) | **Modo 1 (principal)** |
| **C. Navegador remoto en servidor (Chromium + SFU)** | Compleja | Muy alto (1–2 GB RAM/sala, inviable en hosting gratuito) | Alta pero sufre bloqueos antibot y alta latencia | **Descartada para MVP** |

### Flujo de datos
- **Modo 1 (Universal):** `Anfitrión (getDisplayMedia)` → `WebRTC P2P (video + audio)` → `Participantes`. El servidor Flask-SocketIO **no retransmite video**; únicamente gestiona salas, chat, permisos y señalización WebRTC (`offer`, `answer`, `ice_candidate`).
- **Modo 2 (Híbrido):** `Anfitrión` → `Socket.IO (load/play/pause/seek)` → `YouTube IFrame API / HTML5 <video>` en cada participante.

---

## 2. Estructura del Proyecto

```text
watchparty/
├── app.py                     # Composition Root (Flask + Flask-SocketIO)
├── config.py                  # Variables de entorno, STUN/TURN, límites
├── requirements.txt
├── Procfile / render.yaml     # Despliegue en Render (gunicorn + eventlet)
├── .env.example
├── backend/
│   ├── rooms.py               # Salas privadas, códigos aleatorios y reconexión
│   ├── permissions.py         # Validación de membresía y rol de anfitrión
│   ├── chat.py                # Sanitización anti-XSS y rate limiting anti-spam
│   ├── providers.py           # Detección YouTube / MP4 / sitios externos
│   ├── sync.py                # Estado de reproducción sincronizada
│   ├── signaling.py           # Enrutamiento de señalización WebRTC por sala
│   ├── routes.py              # Endpoints HTTP (/api/rooms, /api/config/ice, etc.)
│   └── socket_handlers.py     # Eventos Socket.IO
├── static/
│   ├── css/styles.css         # Tema oscuro moderno y diseño responsivo
│   └── js/
│       ├── utils.js           # escapeHtml, toasts, portapapeles
│       ├── home.js            # Creación y entrada a salas
│       ├── media_capture.js   # Captura getDisplayMedia (audio sin eco/filtros)
│       ├── webrtc.js          # RTCPeerConnection P2P + cola ICE + auto-restart
│       ├── providers.js       # Adaptadores YouTube IFrame y HTML5 Video
│       ├── chat.js            # UI de chat en tiempo real
│       └── room.js            # Orquestador de sala
├── templates/
│   ├── index.html
│   └── room.html
└── tests/
    └── test_backend.py        # Pruebas automatizadas con pytest
```

---

## 3. Limitaciones Reales Documentadas

1. **DRM (Protección de contenido):** Sitios como Netflix, Disney+ o Prime Video usan EME/DRM a nivel de navegador/OS; por seguridad, `getDisplayMedia` captura pantalla negra en esos reproductores. WatchParty no intenta eludir DRM.
2. **Captura de audio:** En Chrome/Edge de escritorio, compartir una **pestaña** permite capturar el audio perfectamente (`Compartir audio de la pestaña`). Compartir una **ventana individual** en Windows/macOS puede no incluir audio según el sistema operativo.
3. **Redes estrictas (NAT simétrico / Firewall) y TURN:** STUN (`stun.l.google.com:19302`) funciona en la mayoría de redes domésticas. Si dos redes bloquean P2P directo, se requiere un servidor **TURN**. Opciones gratuitas como Metered Open Relay tienen límite mensual de tráfico (decenas de GB/mes), por lo que la app soporta configurar `TURN_URLS`, `TURN_USERNAME` y `TURN_CREDENTIAL` por variables de entorno sin depender de un servicio pago obligatorio.
4. **Hosting gratuito (Render Free):** El servidor se suspende tras ~15 minutos sin tráfico; al despertar tarda ~30–50 segundos en responder la primera petición.

---

## 4. Ejecutar Localmente

```bash
cd watchparty
pip install -r requirements.txt
python app.py
```

Abre `http://localhost:5000` en Google Chrome o Microsoft Edge.

### Ejecutar pruebas automatizadas

```bash
cd watchparty
python -m pytest -v
```

---

## 5. Despliegue Gratuito en Render

1. Sube la carpeta `watchparty/` a un repositorio de GitHub.
2. En **Render.com**, crea un **New Web Service** conectado al repositorio (o usa `render.yaml` incluido).
3. Comando de build: `pip install -r requirements.txt`
4. Comando de inicio: `gunicorn --worker-class eventlet -w 1 --bind 0.0.0.0:$PORT app:app`
5. Variables de entorno recomendadas: `FLASK_DEBUG=0`, `SECRET_KEY` (generada), `CORS_ORIGINS=https://tu-app.onrender.com`.

---

## 6. Pasos para Ver un Video Entre Dos Personas

1. El **Anfitrión** entra a la app, escribe su nombre y pulsa **Crear sala privada**.
2. Pulsa **Copiar invitación** y envía el enlace a su compañero.
3. El **Participante** abre el enlace desde otro computador/red e ingresa su nombre.
4. El anfitrión abre cualquier video en otra pestaña de Chrome/Edge, vuelve a WatchParty, pulsa **Compartir video → Elegir pestaña o pantalla**, selecciona la pestaña del video y marca **Compartir audio de la pestaña**.
5. Ambos ven y escuchan el video en tiempo real mientras conversan por el chat lateral.
