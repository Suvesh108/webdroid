'use strict';
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { exec, execSync } = require('child_process');
const adb = require('adbkit');
const Docker = require('dockerode');
const net = require('net');

// ─── Config ──────────────────────────────────────────────────────────────────
const PORT            = process.env.PORT          || 8080;
const REDROID_HOST    = process.env.REDROID_HOST  || 'redroid';
const REDROID_PORT    = process.env.REDROID_PORT  || 5555;
const TARGET          = `${REDROID_HOST}:${REDROID_PORT}`;
const CACHE_FILE      = '/app/public/apps-cache.json';
const ICONS_DIR       = '/app/public/icons';
const SCRCPY_JAR_SRC  = '/app/scrcpy-server.jar';
const SCRCPY_JAR_DEST = '/data/local/tmp/scrcpy-server.jar';
const SCRCPY_TCP_PORT = 27183;

// ─── State ───────────────────────────────────────────────────────────────────
let appCache = {};

function loadCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      appCache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      console.log(`Cache loaded: ${Object.keys(appCache).length} apps`);
    }
  } catch (err) { console.error('Cache load failed:', err.message); }
}

function saveCache() {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(appCache), 'utf8');
  } catch (err) { console.error('Cache save failed:', err.message); }
}

// ─── Infrastructure ──────────────────────────────────────────────────────────
const upload = multer({ dest: '/tmp/uploads/' });

// ponytail: docker.sock optional — status endpoint degrades gracefully if missing
let docker;
try { docker = new Docker({ socketPath: '/var/run/docker.sock' }); }
catch (e) { console.warn('dockerode unavailable:', e.message); }

const client = adb.createClient({ host: '127.0.0.1', port: 5037 });

// ─── Helpers ─────────────────────────────────────────────────────────────────
async function deviceOnline() {
  const devices = await client.listDevices();
  return devices.some(d => d.id === TARGET && d.type === 'device');
}

function parseAapt(stdout) {
  const packageName    = (stdout.match(/package: name='([^']+)'/)    || [])[1] || null;
  const launcherActivity = (stdout.match(/launchable-activity: name='([^']+)'/) || [])[1] || null;
  const appLabel       = (stdout.match(/application: label='([^']+)'/) || [])[1] || packageName || 'Unknown';
  // Try density-specific icon path, then fall back to generic
  const iconPath       = (stdout.match(/application-icon-\d+:'([^']+)'/) || stdout.match(/icon='([^']+)'/) || [])[1] || null;
  return { packageName, launcherActivity, appLabel, iconPath };
}

function shell(cmd) {
  return client.shell(TARGET, cmd);
}

// ─── Express ─────────────────────────────────────────────────────────────────
const app    = express();
const server = http.createServer(app);
const wss    = new WebSocket.Server({ noServer: true });

app.use(cors());
app.use(express.json());
app.use('/icons', express.static(ICONS_DIR));
app.use(express.static('/app/public'));

// GET /api/device/status
app.get('/api/device/status', async (req, res) => {
  let containerState = 'unknown', adbState = 'disconnected';
  try {
    if (docker) {
      const info = await docker.getContainer('webdroid-redroid').inspect();
      containerState = info.State.Status;
    }
  } catch (e) { containerState = 'error'; }
  try {
    adbState = (await deviceOnline()) ? 'connected' : 'disconnected';
  } catch (e) { adbState = 'error'; }
  res.json({ containerState, adbState, deviceTarget: TARGET });
});

// GET /api/apps
app.get('/api/apps', async (req, res) => {
  try {
    if (!(await deviceOnline())) return res.status(503).json({ error: 'Device offline' });
    const stream = await shell('pm list packages -3');
    adb.util.readAll(stream, (err, output) => {
      if (err) return res.status(500).json({ error: err.message });
      const apps = output.toString('utf8').split('\n')
        .map(l => l.trim()).filter(l => l.startsWith('package:'))
        .map(l => {
          const packageName = l.replace('package:', '').trim();
          const cached = appCache[packageName] || {};
          return { packageName, appLabel: cached.appLabel || packageName, hasIcon: cached.hasIcon || false };
        });
      res.json(apps);
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/apk/upload
app.post('/api/apk/upload', upload.single('apk'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No APK file' });
  const apkPath = req.file.path;

  const cleanup = () => { try { fs.unlinkSync(apkPath); } catch (_) {} };

  try {
    if (!(await deviceOnline())) { cleanup(); return res.status(503).json({ error: 'Device offline' }); }

    // Parse metadata
    let meta;
    try {
      meta = parseAapt(execSync(`aapt dump badging "${apkPath}"`, { encoding: 'utf8' }));
    } catch (e) { cleanup(); return res.status(400).json({ error: 'aapt failed — invalid APK' }); }

    if (!meta.packageName) { cleanup(); return res.status(400).json({ error: 'No package name in APK' }); }

    // Install
    await client.install(TARGET, apkPath);
    console.log(`Installed: ${meta.packageName}`);

    // Extract icon
    let hasIcon = false;
    if (meta.iconPath) {
      try {
        fs.mkdirSync(ICONS_DIR, { recursive: true });
        execSync(`unzip -p "${apkPath}" "${meta.iconPath}" > "${ICONS_DIR}/${meta.packageName}.png"`);
        hasIcon = true;
      } catch (_) { /* icon extraction is best-effort */ }
    }

    appCache[meta.packageName] = { ...meta, hasIcon };
    saveCache();
    cleanup();

    res.json({ success: true, ...meta, hasIcon });
  } catch (err) { cleanup(); res.status(500).json({ error: err.message }); }
});

// POST /api/apps/:package/launch
app.post('/api/apps/:package/launch', async (req, res) => {
  const pkg = req.params.package;
  let activity = (appCache[pkg] || {}).launcherActivity;

  // Resolve activity if missing from cache
  if (!activity) {
    try {
      const out = execSync(`adb -s ${TARGET} shell "cmd package resolve-activity --brief ${pkg}"`, { encoding: 'utf8' });
      const line = out.split('\n').map(l => l.trim()).filter(l => l.includes('/'))[0];
      if (line) {
        activity = line.split('/')[1];
        appCache[pkg] = { ...(appCache[pkg] || {}), launcherActivity: activity };
        saveCache();
      }
    } catch (_) {}
  }

  try {
    if (activity) {
      // Normalise: if activity doesn't contain a dot it's a short name, prefix with '.'
      const fullTarget = `${pkg}/${activity.includes('.') ? activity : '.' + activity}`;
      await shell(`am start -n ${fullTarget}`);
      res.json({ success: true, launched: fullTarget });
    } else {
      // ponytail: monkey fallback — works for any app without a known activity
      await shell(`monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`);
      res.json({ success: true, launched: 'monkey' });
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/apps/:package
app.delete('/api/apps/:package', async (req, res) => {
  const pkg = req.params.package;
  try {
    await client.uninstall(TARGET, pkg);
    delete appCache[pkg];
    saveCache();
    const iconPath = `${ICONS_DIR}/${pkg}.png`;
    if (fs.existsSync(iconPath)) fs.unlinkSync(iconPath);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── WebSocket / Screen Stream ────────────────────────────────────────────────
// Protocol (scrcpy v2.0):
//   Handshake  = 1 dummy byte + 64 device name + 4 codec id + 4 width + 4 height = 77 bytes
//   Each frame = 12-byte header (8 PTS+flags | 4 size) + N payload bytes
//
// We relay to the browser as:
//   Text  JSON { type:'init', codec, width, height, deviceName }
//   Binary  Uint8[0]=flags  Float64BE[1]=pts  Uint8[9+]=h264 payload

wss.on('connection', async (ws) => {
  let tcpSocket = null, shellStream = null, isClosed = false;

  const cleanup = () => {
    if (isClosed) return;
    isClosed = true;
    tcpSocket?.destroy();
    shellStream?.end();
    // Fire-and-forget cleanup — don't block on these
    exec(`adb -s ${TARGET} shell pkill -f scrcpy.Server`);
    exec(`adb -s ${TARGET} forward --remove tcp:${SCRCPY_TCP_PORT}`);
  };

  ws.on('close', cleanup);
  ws.on('error', cleanup);

  try {
    if (!(await deviceOnline())) {
      ws.send(JSON.stringify({ error: 'Device offline' }));
      return ws.close();
    }

    // Push server jar
    const transfer = await client.push(TARGET, SCRCPY_JAR_SRC, SCRCPY_JAR_DEST);
    await new Promise((res, rej) => transfer.on('end', res).on('error', rej));

    // Start scrcpy-server
    const scrcpyCmd = `CLASSPATH=${SCRCPY_JAR_DEST} app_process / com.genymobile.scrcpy.Server 2.0 tunnel_forward=true control=true audio=false log_level=info`;
    shellStream = await client.shell(TARGET, scrcpyCmd);
    shellStream.on('data', d => process.stdout.write('[scrcpy] ' + d));
    shellStream.on('error', cleanup);

    // ADB forward
    execSync(`adb -s ${TARGET} forward tcp:${SCRCPY_TCP_PORT} localabstract:scrcpy`);

    // Connect TCP with exponential-ish backoff (6 tries × 500 ms)
    let retries = 0;
    const connectTcp = () => {
      if (isClosed) return;
      // Each retry gets a fresh buffer and frame state
      let buffer = Buffer.alloc(0);
      let handshakeDone = false;
      let frameHeader = null, frameSize = 0, isConfig = false, isKeyFrame = false, pts = 0;

      tcpSocket = net.connect({ port: SCRCPY_TCP_PORT, host: '127.0.0.1' });

      tcpSocket.on('error', err => {
        if (retries++ < 6) { setTimeout(connectTcp, 500); }
        else { ws.send(JSON.stringify({ error: 'TCP connect failed: ' + err.message })); ws.close(); }
      });

      tcpSocket.on('data', chunk => {
        if (isClosed) return;
        buffer = Buffer.concat([buffer, chunk]);

        // ── Handshake (77 bytes) ──────────────────────────────────────
        if (!handshakeDone) {
          if (buffer.length < 77) return;
          const hs = buffer.subarray(0, 77);
          buffer = buffer.subarray(77);
          handshakeDone = true;

          const deviceName  = hs.subarray(1, 65).toString('utf8').replace(/\0/g, '').trim();
          const codecIdVal  = hs.readUInt32BE(65);
          const width       = hs.readUInt32BE(69);
          const height      = hs.readUInt32BE(73);
          const codec       = codecIdVal === 0x68323634 ? 'h264' : codecIdVal === 0x68323635 ? 'h265' : 'av1';

          ws.send(JSON.stringify({ type: 'init', codec, width, height, deviceName }));
        }

        // ── Frame loop ────────────────────────────────────────────────
        while (!isClosed) {
          if (!frameHeader) {
            if (buffer.length < 12) break;
            const hdr = buffer.subarray(0, 12);
            buffer = buffer.subarray(12);

            const paf = hdr.readBigUInt64BE(0);
            isConfig   = (paf & (1n << 63n)) !== 0n;
            isKeyFrame = (paf & (1n << 62n)) !== 0n;
            pts        = Number(paf & ~((1n << 63n) | (1n << 62n)));
            frameSize  = hdr.readUInt32BE(8);
            frameHeader = hdr; // truthy sentinel
          }

          if (buffer.length < frameSize) break;

          const payload = buffer.subarray(0, frameSize);
          buffer = buffer.subarray(frameSize);
          frameHeader = null;

          // flags: 0=delta 1=key 2=config
          const flags = isConfig ? 2 : isKeyFrame ? 1 : 0;
          const msg = Buffer.allocUnsafe(9 + payload.length);
          msg.writeUInt8(flags, 0);
          msg.writeDoubleBE(pts, 1);
          payload.copy(msg, 9);
          if (ws.readyState === WebSocket.OPEN) ws.send(msg);
        }
      });

      tcpSocket.on('close', cleanup);
    };

    setTimeout(connectTcp, 600); // give app_process ~600 ms to bind

  } catch (err) {
    ws.send(JSON.stringify({ error: err.message }));
    cleanup();
  }

  // ── Input relay (adb shell fallback) ─────────────────────────────────────
  // ponytail: binary scrcpy control protocol stubbed — adb shell covers v1 interactions
  const KEY_MAP = { Backspace: 67, Enter: 66, Home: 3, Back: 4, Escape: 4, Menu: 82 };
  ws.on('message', msg => {
    try {
      const d = JSON.parse(msg.toString());
      if (d.type === 'tap')   shell(`input tap ${d.x} ${d.y}`);
      else if (d.type === 'swipe') shell(`input swipe ${d.x1} ${d.y1} ${d.x2} ${d.y2} ${d.duration || 300}`);
      else if (d.type === 'key') {
        const kc = KEY_MAP[d.key];
        if (kc)         shell(`input keyevent ${kc}`);
        else if (d.key?.length === 1) shell(`input text ${d.key}`);
      }
      // TODO: replace with binary scrcpy control messages for lower latency
    } catch (_) {}
  });
});

server.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, `http://x`).pathname === '/stream')
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  else
    socket.destroy();
});

// ─── Boot ─────────────────────────────────────────────────────────────────────
function adbConnect() {
  exec('adb start-server', () => {
    exec(`adb connect ${TARGET}`, (_, out) => console.log('ADB:', out?.trim()));
  });
}

function keepAlive() {
  // ponytail: 15s is plenty — 5s caused reconnect storms in testing
  deviceOnline().then(ok => { if (!ok) exec(`adb connect ${TARGET}`); }).catch(() => {});
}

loadCache();
adbConnect();
server.listen(PORT, () => {
  console.log(`Webdroid bridge listening on :${PORT}  →  ${TARGET}`);
  setInterval(keepAlive, 15_000);
});
