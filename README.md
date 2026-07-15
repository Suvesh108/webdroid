# Webdroid

**Browser-based Android emulator manager.** Upload an APK, install it into a real Android system running in Docker ([redroid](https://github.com/remote-android/redroid-doc)), and interact with it through a live H.264 stream — no ADB client or Android Studio required on the host.

---

## Table of Contents

1. [Architecture](#architecture)
2. [Component Breakdown](#component-breakdown)
3. [Data Flow](#data-flow)
4. [Host Prerequisites](#host-prerequisites)
5. [Installation](#installation)
6. [Running the Stack](#running-the-stack)
7. [Development Workflow](#development-workflow)
8. [API Reference](#api-reference)
9. [WebSocket Protocol](#websocket-protocol)
10. [Known Limitations](#known-limitations)
11. [Troubleshooting](#troubleshooting)

---

## Architecture

```
┌────────────────────────────────────────────────────────────────┐
│                        Host Machine                            │
│                                                                │
│  ┌─────────────────────┐      ┌─────────────────────────────┐ │
│  │   Browser (Chrome)  │      │        Docker Engine        │ │
│  │                     │      │                             │ │
│  │  React + WebCodecs  │      │  ┌──────────────────────┐  │ │
│  │  (Vite dev server   │      │  │   bridge-server      │  │ │
│  │   localhost:3000)   │      │  │   (Node.js :8080)    │  │ │
│  │                     │      │  │                      │  │ │
│  │  ┌──────────────┐   │      │  │  Express REST API    │  │ │
│  │  │  canvas H264 │◄──┼──────┼──┤  WebSocket /stream  │  │ │
│  │  │  VideoDecoder│   │  WS  │  │  adbkit client      │  │ │
│  │  └──────────────┘   │      │  │  dockerode          │  │ │
│  │                     │      │  └──────────┬───────────┘  │ │
│  │  REST /api/*  ──────┼──────┼─────────────┘             │ │
│  └─────────────────────┘      │        ADB (TCP :5037)     │ │
│                               │             │               │ │
│                               │  ┌──────────▼───────────┐  │ │
│                               │  │   redroid container  │  │ │
│                               │  │   (Android 13 AOSP)  │  │ │
│                               │  │                      │  │ │
│                               │  │  scrcpy-server.jar   │  │ │
│                               │  │  ADB :5555           │  │ │
│                               │  └──────────────────────┘  │ │
│                               └─────────────────────────────┘ │
└────────────────────────────────────────────────────────────────┘
```

### Three-service design

| Service | Technology | Role |
|---|---|---|
| `frontend` | React + Vite + TypeScript | Browser UI: upload, app library, canvas stream, gestures |
| `bridge-server` | Node.js + Express + ws | REST API, ADB proxy, scrcpy TCP↔WS bridge |
| `redroid` | Docker + Android 13 AOSP | Real Android kernel running inside a container |

The browser **never** touches ADB directly. All Android communication goes through the bridge-server over a clean HTTP/WebSocket API.

---

## Component Breakdown

### `bridge-server/index.js`

Single-file Node server (~260 lines). Responsibilities:

```
┌─────────────────────────────────────────────────────┐
│ bridge-server/index.js                              │
│                                                     │
│  Express REST                                       │
│   ├── POST /api/apk/upload                          │
│   │    multer → aapt metadata → adb install         │
│   │    → unzip icon → in-memory cache               │
│   ├── GET  /api/apps          (pm list packages -3) │
│   ├── POST /api/apps/:pkg/launch  (am start / monkey│
│   ├── DEL  /api/apps/:pkg     (adb uninstall)       │
│   └── GET  /api/device/status (dockerode + adbkit)  │
│                                                     │
│  WebSocket /stream                                  │
│   ├── push scrcpy-server.jar  (adb push)            │
│   ├── start app_process       (adb shell)           │
│   ├── adb forward tcp:27183   (execSync)            │
│   ├── TCP socket 127.0.0.1:27183                    │
│   │    ├── 77-byte handshake parse                  │
│   │    └── 12-byte frame header loop → WS binary   │
│   └── WS message → adb shell input (tap/swipe/key)  │
│                                                     │
│  Keep-alive                                         │
│   └── setInterval(15s) → adb connect if offline    │
└─────────────────────────────────────────────────────┘
```

**Key dependencies:**
- `adbkit` — ADB client (communicates with the local `adb` daemon over TCP 5037)
- `dockerode` — inspects the `webdroid-redroid` container via `/var/run/docker.sock`
- `multer` — multipart APK file upload handling
- `ws` — WebSocket server on the same HTTP server (upgraded from `/stream`)

### `frontend/src/`

```
src/
├── App.tsx                  — layout shell, shared state (fps, latency, refresh)
├── components/
│   ├── UploadZone.tsx       — drag/drop APK upload with XHR progress bar
│   ├── AppLibrary.tsx       — installed app grid, right-click context menu
│   ├── DeviceViewport.tsx   — WebSocket + WebCodecs + canvas + gesture relay
│   └── StatusBar.tsx        — container state, ADB state, FPS, latency
├── index.css                — CSS custom properties, phone frame, glassmorphism
└── main.tsx                 — React DOM mount
```

### `docker-compose.yml`

```yaml
redroid:         # privileged Android container, ADB :5555
bridge-server:   # built from ./bridge-server, exposes :8080
                 # mounts /var/run/docker.sock for container inspection
```

---

## Data Flow

### APK Upload & Install

```
Browser                bridge-server              redroid
   │                        │                        │
   │ POST /api/apk/upload   │                        │
   │ (multipart/form-data)  │                        │
   │───────────────────────►│                        │
   │                        │ aapt dump badging APK  │
   │                        │ (extract metadata)     │
   │                        │                        │
   │                        │ adb install APK        │
   │                        │───────────────────────►│
   │                        │◄───────────────────────│
   │                        │ unzip icon from APK    │
   │                        │ save to /app/public    │
   │◄───────────────────────│                        │
   │ { packageName, label,  │                        │
   │   hasIcon, activity }  │                        │
```

### Screen Streaming

```
Browser                bridge-server              redroid
   │                        │                        │
   │ WS connect /stream     │                        │
   │───────────────────────►│                        │
   │                        │ adb push scrcpy.jar    │
   │                        │───────────────────────►│
   │                        │ adb shell app_process  │
   │                        │  (start scrcpy-server) │
   │                        │───────────────────────►│
   │                        │ adb forward tcp:27183  │
   │                        │  localabstract:scrcpy  │
   │                        │                        │
   │                        │ TCP connect :27183     │
   │                        │ ──── 77-byte handshake ◄┤
   │◄───────────────────────│                        │
   │ JSON { type:'init',    │                        │
   │   codec, w, h, name }  │                        │
   │                        │                        │
   │                        │ ◄─── 12-byte header ───┤
   │                        │ ◄─── N-byte H264 frame ┤
   │◄───────────────────────│                        │
   │ Binary frame           │                        │
   │ [flags|pts|h264 bytes] │                        │
   │                        │                        │
   │ JSON { type:'tap',     │                        │
   │   x, y }               │                        │
   │───────────────────────►│                        │
   │                        │ adb shell input tap x y│
   │                        │───────────────────────►│
```

### WS Binary Frame Format

Each video binary message from bridge-server → browser:

```
Offset  Size  Description
──────  ────  ──────────────────────────────────────────
0       1 B   flags  (0=delta  1=keyframe  2=config/SPS)
1       8 B   PTS microseconds (big-endian float64)
9       N B   raw Annex-B H.264 NAL unit(s)
```

The browser feeds each packet into `VideoDecoder` as `EncodedVideoChunk` (type `'key'` for flags 1 or 2, `'delta'` for 0).

---

## Host Prerequisites

Webdroid requires **Linux** as the Docker host (bare metal or a Linux VM — **not** Docker Desktop on Windows/macOS without WSL2 kernel module support).

### 1. Load kernel modules

redroid needs Android's binder IPC and ashmem shared memory drivers:

```bash
sudo modprobe binder_linux devices="binder,hwbinder,vndbinder"
sudo modprobe ashmem_linux
```

Verify they are loaded:

```bash
lsmod | grep -E 'binder|ashmem'
```

To persist across reboots:

```bash
echo -e "binder_linux\nashmem_linux" | sudo tee /etc/modules-load.d/redroid.conf
echo 'options binder_linux devices="binder,hwbinder,vndbinder"' | sudo tee /etc/modprobe.d/binder.conf
```

> **Ubuntu 22.04+ / Debian 12+**: the kernel ships `binderfs` — you may only need:
> `sudo mount -t binder binder /sys/fs/binder`

### 2. Docker

Docker Engine ≥ 24 with privileged container support:

```bash
docker --version       # ≥ 24.x
docker compose version # ≥ 2.x (plugin, not docker-compose v1)
```

### 3. Node.js (for local frontend dev only)

```bash
node --version  # ≥ 18
npm --version   # ≥ 9
```

### 4. Browser

Google Chrome, Microsoft Edge, or any Chromium-based browser that supports:
- **WebCodecs API** (`VideoDecoder`)
- **WebSockets**

Firefox and Safari do **not** yet support `VideoDecoder` by default (as of mid-2025).

---

## Installation

```bash
# Clone or copy the project
cd /path/to/webdroid

# Install frontend dependencies (bridge-server deps are installed inside Docker)
cd frontend && npm install && cd ..
```

---

## Running the Stack

### Step 1 — Load kernel modules (once per boot)

```bash
sudo modprobe binder_linux devices="binder,hwbinder,vndbinder"
sudo modprobe ashmem_linux
```

### Step 2 — Build and start Docker services

```bash
# From the project root
docker compose up --build
```

This starts:
- `webdroid-redroid` on port `5555` (ADB)
- `webdroid-bridge-server` on port `8080` (REST + WebSocket)

Wait ~30 seconds for the Android system to fully boot (watch logs: `docker compose logs -f redroid`).

### Step 3 — Start frontend dev server

```bash
cd frontend
npm run dev
```

Open **http://localhost:3000** in Chrome or Edge.

### Step 4 — Use

1. **Upload an APK**: drag a `.apk` file onto the left panel or click to browse.
2. **Install**: progress bar shows upload → installing. Card appears on success.
3. **App Library**: installed third-party apps appear in the grid. Click to launch, right-click to uninstall.
4. **Screen Stream**: the phone frame on the right auto-connects to the stream. Click/drag on the canvas to interact.
5. **Status bar**: bottom bar shows container state, ADB state, FPS, and latency.

---

## Development Workflow

### Local bridge-server (outside Docker)

If you want to iterate on `bridge-server` without rebuilding the image:

```bash
# Requires adb installed locally and redroid running on localhost:5555
cd bridge-server
npm install
REDROID_HOST=localhost REDROID_PORT=5555 node index.js
```

Then update `frontend/vite.config.ts` to point to `http://localhost:8080`.

### Rebuilding just one service

```bash
docker compose up --build bridge-server
```

### Watching redroid logs

```bash
docker compose logs -f redroid
```

### Connecting to redroid with a local ADB client (debugging)

```bash
adb connect localhost:5555
adb -s localhost:5555 shell
```

---

## API Reference

All endpoints are on the bridge-server at `http://localhost:8080`.

### `GET /api/device/status`

Returns the container and ADB connection state.

```json
{
  "containerState": "running",
  "adbState": "connected",
  "deviceTarget": "redroid:5555"
}
```

`containerState` values: `running`, `exited`, `paused`, `unknown`, `error`  
`adbState` values: `connected`, `disconnected`, `error`

---

### `POST /api/apk/upload`

Multipart form upload. Field name: `apk`.

**Request:**
```
Content-Type: multipart/form-data
Body: apk=<file.apk>
```

**Response (success):**
```json
{
  "success": true,
  "packageName": "com.example.myapp",
  "appLabel": "My App",
  "launcherActivity": ".MainActivity",
  "hasIcon": true
}
```

**Response (error):**
```json
{ "error": "aapt failed — invalid APK" }
```

Icon (if extracted) is served at `/icons/{packageName}.png`.

---

### `GET /api/apps`

Lists installed third-party packages.

**Response:**
```json
[
  {
    "packageName": "com.example.myapp",
    "appLabel": "My App",
    "hasIcon": true
  }
]
```

---

### `POST /api/apps/:package/launch`

Starts the app's launcher activity.

**Response:**
```json
{ "success": true, "launched": "com.example.myapp/.MainActivity" }
```

If no launcher activity is known, falls back to `adb shell monkey`.

---

### `DELETE /api/apps/:package`

Uninstalls the package and removes cached metadata and icon.

**Response:**
```json
{ "success": true }
```

---

## WebSocket Protocol

Connect to `ws://localhost:8080/stream` (or via Vite proxy at `ws://localhost:3000/stream`).

### Server → Client

**Handshake message** (JSON text, first message after connection):
```json
{
  "type": "init",
  "codec": "h264",
  "width": 720,
  "height": 1280,
  "deviceName": "redroid"
}
```

**Video frames** (binary ArrayBuffer):
```
[0]     uint8   flags  (0=delta, 1=keyframe, 2=config/SPS+PPS)
[1..8]  float64 PTS in microseconds (big-endian)
[9..]   bytes   raw Annex-B H.264 NAL unit
```

**Error message** (JSON text):
```json
{ "error": "Device offline" }
```

### Client → Server

All messages are JSON text:

**Tap:**
```json
{ "type": "tap", "x": 360, "y": 640 }
```

**Swipe:**
```json
{ "type": "swipe", "x1": 360, "y1": 900, "x2": 360, "y2": 400, "duration": 300 }
```

**Key event:**
```json
{ "type": "key", "key": "Back" }
```

Supported key names: `Back`, `Home`, `Menu`, `Enter`, `Backspace`, `Escape`, any single printable character.

Coordinates are in **device resolution space** (720×1280 by default). The frontend maps canvas pixel coordinates to device coordinates automatically.

---

## Known Limitations

### APK Architecture
The default `redroid/redroid:13.0.0-latest` image is `x86_64`. **ARM-only APKs will not run** without a translation layer (libhoudini). Options:
- Use APKs built with `x86`/`x86_64` ABI (common for emulator-targeted builds and most modern apps that include all ABIs).
- Use an ARM64 Linux host machine (e.g. AWS Graviton, Raspberry Pi 5 CM) and the matching redroid ARM image.
- Build a custom redroid image with libhoudini (requires an Intel licence).

### Touch Input Latency
Input currently uses `adb shell input tap/swipe`, which has ~100–300 ms overhead per gesture due to ADB round-trip overhead. The scrcpy binary control protocol (which injects touch events directly at 1–10 ms) is stubbed in the code — see the `// TODO` comment in `bridge-server/index.js`'s ws message handler.

### Single Concurrent Stream
Only one WebSocket client can stream at a time. Starting a second `/stream` connection will conflict with the existing `adb forward tcp:27183`. Add a per-connection port allocator if multi-viewer support is needed.

### Screen Resolution
Default is `720×1280` at 320 DPI. Change in `docker-compose.yml`:
```yaml
command:
  - androidboot.redroid_width=1080
  - androidboot.redroid_height=1920
  - androidboot.redroid_dpi=480
```

### Audio
scrcpy-server is started with `audio=false`. Audio streaming is not implemented.

### HTTPS / WSS
The frontend connects with `ws://`. For production behind a reverse proxy (nginx/Caddy), terminate TLS at the proxy and forward WebSocket upgrades to port 8080.

---

## Troubleshooting

### redroid container exits immediately

```bash
docker compose logs redroid
```

Almost always a missing kernel module. Re-run:
```bash
sudo modprobe binder_linux devices="binder,hwbinder,vndbinder"
sudo modprobe ashmem_linux
docker compose up redroid
```

### "Device offline" in the status bar

The bridge-server reconnects every 15 seconds. If it stays offline:
```bash
# Check ADB from inside the bridge-server container
docker exec -it webdroid-bridge-server adb devices
# Should show:  redroid:5555  device
```

If not, verify the `redroid` container is fully booted (takes ~30–60 s on first run).

### APK install fails with "INSTALL_FAILED_NO_MATCHING_ABIS"

Your APK only contains ARM native code. See [APK Architecture](#apk-architecture) above.

### Stream shows spinner forever

scrcpy-server needs ~600 ms to bind its socket. If it consistently fails:
```bash
docker exec -it webdroid-bridge-server bash
adb -s redroid:5555 shell CLASSPATH=/data/local/tmp/scrcpy-server.jar \
  app_process / com.genymobile.scrcpy.Server 2.0 \
  tunnel_forward=true control=true audio=false log_level=verbose
```

Check the output for version mismatch errors. The jar downloaded in `Dockerfile` is v2.0.

### Canvas blank after "init" message received

WebCodecs requires that the first frames fed to `VideoDecoder` after configuration include SPS+PPS NAL units (flags=2 packets). These arrive as the first frames from scrcpy-server. If your decoder rejects them, check that the codec string `avc1.64002a` matches your Android device's encoder output profile.
