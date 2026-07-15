import React, { useState, useEffect, useRef } from 'react';
import { Power, MonitorPlay, Keyboard, ChevronLeft, Home, Menu, RefreshCw, Volume2, VolumeX } from 'lucide-react';

type StreamStatus = 'disconnected' | 'connecting' | 'streaming' | 'error';

interface Props {
  onFpsUpdate: (fps: number) => void;
  onLatencyUpdate: (ms: number) => void;
  onStatusChange: (s: StreamStatus) => void;
  onLog: (line: string, type?: 'info' | 'warn' | 'error' | 'success') => void;
  refreshTrigger: number;
}

export const DeviceViewport = ({ onFpsUpdate, onLatencyUpdate, onStatusChange, onLog, refreshTrigger }: Props) => {
  const canvasRef    = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef        = useRef<WebSocket | null>(null);
  const decoderRef   = useRef<VideoDecoder | null>(null);
  const statusRef    = useRef<StreamStatus>('disconnected');
  const perfRef      = useRef({ count: 0, last: 0 });

  const [deviceRes, setDeviceRes]       = useState({ w: 720, h: 1280 });
  const [status, setStatus]             = useState<StreamStatus>('disconnected');
  const [errorMsg, setErrorMsg]         = useState<string | null>(null);
  const [keyboardActive, setKeyboardActive] = useState(false);

  const gestureRef = useRef<{ x: number; y: number; t: number } | null>(null);

  function updateStatus(s: StreamStatus) {
    statusRef.current = s;
    setStatus(s);
    onStatusChange(s);
  }

  function stopStream() {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
      onLog('WebSocket connection closed.', 'warn');
    }
    try {
      if (decoderRef.current?.state !== 'closed') {
        decoderRef.current?.close();
      }
    } catch (_) {}
    decoderRef.current = null;
    updateStatus('disconnected');
    onFpsUpdate(0);
    onLatencyUpdate(0);
  }

  function startStream() {
    stopStream();
    updateStatus('connecting');
    setErrorMsg(null);
    onLog('Initiating stream decoder session...', 'info');

    if (!('VideoDecoder' in window)) {
      const err = 'WebCodecs not supported by this browser.';
      setErrorMsg(err);
      onLog(err, 'error');
      updateStatus('error');
      return;
    }

    const canvas = canvasRef.current;
    const ctx    = canvas?.getContext('2d');
    if (!canvas || !ctx) {
      onLog('Canvas rendering context not found', 'error');
      return;
    }

    perfRef.current = { count: 0, last: performance.now() };

    const decoder = new VideoDecoder({
      output: frame => {
        if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
          canvas.width  = frame.displayWidth;
          canvas.height = frame.displayHeight;
        }
        ctx.drawImage(frame, 0, 0);
        frame.close();

        perfRef.current.count++;
        const now = performance.now(), dt = now - perfRef.current.last;
        if (dt >= 1000) {
          onFpsUpdate(Math.round(perfRef.current.count * 1000 / dt));
          perfRef.current = { count: 0, last: now };
        }
      },
      error: e => {
        const msg = `VideoDecoder error: ${e.message}`;
        setErrorMsg(msg);
        onLog(msg, 'error');
        updateStatus('error');
        stopStream();
      }
    });

    decoder.configure({ codec: 'avc1.64002a', avc: { format: 'annexb' }, optimizeForLatency: true } as any);
    decoderRef.current = decoder;

    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${protocol}://${location.host}/stream`);
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    ws.onopen = () => {
      onLog('Relay stream WebSocket opened successfully.', 'success');
    };

    ws.onmessage = evt => {
      if (typeof evt.data === 'string') {
        try {
          const d = JSON.parse(evt.data);
          if (d.type === 'init') {
            setDeviceRes({ w: d.width, h: d.height });
            onLog(`Handshake completed. Mode: ${d.codec.toUpperCase()} (${d.width}x${d.height}) device: ${d.deviceName}`, 'success');
            updateStatus('streaming');
          } else if (d.error) {
            setErrorMsg(d.error);
            onLog(d.error, 'error');
            updateStatus('error');
            stopStream();
          }
        } catch (e) {
          console.error(e);
        }
        return;
      }

      const buf    = evt.data as ArrayBuffer;
      if (buf.byteLength < 9) return;
      const view   = new DataView(buf);
      const flags  = view.getUint8(0);
      const pts    = view.getFloat64(1);
      const sendMs = performance.now();

      const chunk = new EncodedVideoChunk({
        type:      (flags > 0) ? 'key' : 'delta',
        timestamp: pts,
        data:      new Uint8Array(buf, 9)
      });

      try {
        if (decoderRef.current?.state === 'configured') {
          decoderRef.current.decode(chunk);
          onLatencyUpdate(Math.round(performance.now() - sendMs));
        }
      } catch (_) {}
    };

    ws.onclose = () => {
      onLog('Relay stream WebSocket disconnected.', 'warn');
      if (statusRef.current !== 'error') updateStatus('disconnected');
    };

    ws.onerror = () => {
      const err = 'Relay socket encountered an error.';
      setErrorMsg(err);
      onLog(err, 'error');
      updateStatus('error');
      stopStream();
    };
  }

  useEffect(() => {
    startStream();
    return stopStream;
  }, [refreshTrigger]); // eslint-disable-line

  function toDeviceCoords(e: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const r = canvas.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - r.left) / r.width)  * deviceRes.w),
      y: Math.round(((e.clientY - r.top)  / r.height) * deviceRes.h)
    };
  }

  function send(msg: object) {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    }
  }

  const onMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const c = toDeviceCoords(e);
    if (!c) return;
    gestureRef.current = { x: c.x, y: c.y, t: performance.now() };
  };

  const onMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (!gestureRef.current) return;
    const { x: sx, y: sy, t } = gestureRef.current;
    gestureRef.current = null;
    const c = toDeviceCoords(e);
    if (!c) return;
    const dist = Math.hypot(c.x - sx, c.y - sy);
    if (dist > 15) {
      const duration = Math.round(performance.now() - t);
      send({ type: 'swipe', x1: sx, y1: sy, x2: c.x, y2: c.y, duration });
      onLog(`Swipe event: (${sx},${sy}) to (${c.x},${c.y}) in ${duration}ms`, 'info');
    } else {
      send({ type: 'tap', x: sx, y: sy });
      onLog(`Tap event: (${sx},${sy})`, 'info');
    }
    containerRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (['Control','Shift','Alt','Meta'].includes(e.key)) return;
    e.preventDefault();
    send({ type: 'key', key: e.key });
    onLog(`Keyboard input relay: ${e.key}`, 'info');
  };

  const navClick = (key: string) => {
    send({ type: 'key', key });
    onLog(`Navigation shortcut sent: ${key}`, 'info');
  };

  return (
    <div className="viewport-area flex-1 w-full h-full flex justify-center items-center">
      {/* Floating control dock bar */}
      <div 
        className="glass-effect flex flex-col gap-2 p-2.5 mr-6 rounded-2xl"
        style={{
          boxShadow: '0 10px 30px rgba(0,0,0,0.5)',
          border: '1px solid rgba(255,255,255,0.06)'
        }}
      >
        <button 
          onClick={() => navClick('Back')} 
          disabled={status !== 'streaming'}
          className="nav-btn w-10 h-10 flex items-center justify-center rounded-xl transition-all"
          title="Back (ESC)"
        >
          <ChevronLeft size={18} />
        </button>
        <button 
          onClick={() => navClick('Home')} 
          disabled={status !== 'streaming'}
          className="nav-btn w-10 h-10 flex items-center justify-center rounded-xl transition-all"
          title="Home"
        >
          <Home size={16} />
        </button>
        <button 
          onClick={() => navClick('Menu')} 
          disabled={status !== 'streaming'}
          className="nav-btn w-10 h-10 flex items-center justify-center rounded-xl transition-all"
          title="Recents"
        >
          <Menu size={16} />
        </button>
        <div style={{ height: '1px', backgroundColor: 'var(--border-subtle)', margin: '4px 0' }} />
        <button 
          onClick={() => navClick('VolumeUp')} 
          disabled={status !== 'streaming'}
          className="nav-btn w-10 h-10 flex items-center justify-center rounded-xl transition-all"
          title="Volume Up"
        >
          <Volume2 size={16} />
        </button>
        <button 
          onClick={() => navClick('VolumeDown')} 
          disabled={status !== 'streaming'}
          className="nav-btn w-10 h-10 flex items-center justify-center rounded-xl transition-all"
          title="Volume Down"
        >
          <VolumeX size={16} />
        </button>
        <button 
          onClick={startStream}
          className="nav-btn w-10 h-10 flex items-center justify-center rounded-xl transition-all text-violet-400 hover:text-violet-300"
          title="Reconnect Stream"
        >
          <RefreshCw size={15} />
        </button>
      </div>

      {/* Screen Frame Mockup */}
      <div className="flex flex-col items-center gap-4">
        <div
          ref={containerRef}
          className={`phone-mockup ${status === 'streaming' ? 'connected' : ''}`}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onFocus={() => setKeyboardActive(true)}
          onBlur={() => setKeyboardActive(false)}
          style={{ outline: 'none' }}
        >
          <div className="phone-notch"><div className="camera-lens" /></div>

          <div className="phone-screen-container">
            {status === 'streaming' ? (
              <canvas ref={canvasRef} className="phone-screen" onMouseDown={onMouseDown} onMouseUp={onMouseUp} />
            ) : (
              <div className="flex flex-col items-center justify-center p-6 text-center text-slate-400 gap-4 h-full w-full">
                {status === 'connecting' && (
                  <>
                    <div className="w-12 h-12 rounded-full border-2 border-violet-500 border-t-transparent animate-spin" />
                    <div>
                      <p style={{ fontWeight: 600, color: '#f8fafc' }}>Connecting…</p>
                      <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>ADB pipeline establishing</p>
                    </div>
                  </>
                )}

                {status === 'disconnected' && (
                  <>
                    <div className="p-4 bg-slate-900/60 rounded-full text-slate-500"><MonitorPlay size={32} /></div>
                    <div>
                      <p style={{ fontWeight: 600, color: '#f8fafc' }}>Console Offline</p>
                      <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>Click connect to launch streamer</p>
                    </div>
                    <button onClick={startStream} className="px-4 py-2 bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold rounded-lg transition-colors mt-2" style={{ cursor: 'pointer', border: 'none' }}>
                      Start Console
                    </button>
                  </>
                )}

                {status === 'error' && (
                  <>
                    <div className="p-4 bg-rose-950/20 rounded-full text-rose-400"><Power size={32} /></div>
                    <div>
                      <p style={{ fontWeight: 600, color: '#ef4444' }}>Stream Connection Error</p>
                      <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px', maxWidth: '240px' }}>
                        {errorMsg || 'Failed to start stream.'}
                      </p>
                    </div>
                    <button onClick={startStream} className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg transition-colors mt-2" style={{ cursor: 'pointer', border: 'none' }}>
                      Retry
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {status === 'streaming' && (
          <div className="flex gap-4 items-center">
            <div className="flex items-center gap-1.5 px-3 py-1 bg-slate-900/60 rounded-full text-xs"
              style={{ color: keyboardActive ? 'var(--color-success)' : 'var(--text-secondary)', border: '1px solid', borderColor: keyboardActive ? 'rgba(16,185,129,0.2)' : 'var(--border-subtle)', transition: 'all 0.2s' }}>
              <Keyboard size={14} />
              <span>{keyboardActive ? 'Keyboard Relay Active' : 'Click frame to type'}</span>
            </div>
            <button onClick={stopStream} className="text-xs font-semibold text-rose-400 hover:text-rose-300 transition-colors" style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
              Disconnect
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
