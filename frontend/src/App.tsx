import { useState, useEffect, useRef } from 'react';
import { Smartphone, HardDrive, Terminal, UploadCloud, RefreshCw } from 'lucide-react';
import { UploadZone } from './components/UploadZone';
import { AppLibrary } from './components/AppLibrary';
import { DeviceViewport } from './components/DeviceViewport';
import { StatusBar } from './components/StatusBar';

type StreamStatus = 'disconnected' | 'connecting' | 'streaming' | 'error';
type ActiveTab = 'library' | 'upload' | 'diagnostics';

interface LogLine {
  text: string;
  type: 'info' | 'warn' | 'error' | 'success';
  time: string;
}

function App() {
  const [refresh, setRefresh] = useState(0);
  const [fps, setFps]         = useState(0);
  const [latency, setLatency] = useState(0);
  const [streamStatus, setStreamStatus] = useState<StreamStatus>('disconnected');
  const [activeTab, setActiveTab] = useState<ActiveTab>('library');
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const terminalEndRef = useRef<HTMLDivElement>(null);

  // Add a log line to console
  const log = (text: string, type: 'info' | 'warn' | 'error' | 'success' = 'info') => {
    const time = new Date().toLocaleTimeString();
    setLogs(prev => [...prev.slice(-99), { text, type, time }]);
  };

  useEffect(() => {
    log('Webdroid console starting...', 'info');
    log('Waiting for device connection...', 'info');
  }, []);

  // Auto scroll terminal logs
  useEffect(() => {
    terminalEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs, activeTab]);

  // Window drag over overlay controls
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    // Only disable if leaving the window
    if (e.clientX === 0 && e.clientY === 0) {
      setDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      const file = e.dataTransfer.files[0];
      if (file.name.endsWith('.apk')) {
        // Change tab to upload so the user sees the progress indicator
        setActiveTab('upload');
        // Trigger manual upload via global reference or simulated action
        // For simplicity, we can log it and let them use the drop zone, but wait:
        // We can pass the file directly to the drop zone.
        // To keep it simple, we inform them of drag overlay, but we can also just register a custom event.
        const event = new CustomEvent('globalApkDrop', { detail: file });
        window.dispatchEvent(event);
      } else {
        log('Rejected drop: only .apk files are supported.', 'error');
      }
    }
  };

  // Listen to custom drop event inside UploadZone
  useEffect(() => {
    const handleGlobalDrop = (e: Event) => {
      const file = (e as CustomEvent).detail as File;
      log(`APK file caught from workspace drop: ${file.name}`, 'info');
    };
    window.addEventListener('globalApkDrop', handleGlobalDrop);
    return () => window.removeEventListener('globalApkDrop', handleGlobalDrop);
  }, []);

  const handleSyncClick = () => {
    setRefresh(r => r + 1);
    log('Manual status synchronization requested.', 'info');
  };

  return (
    <div 
      className="app-layout"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Global Drag-over neon overlay screen */}
      {dragOver && (
        <div className="drag-over-overlay">
          <div className="drag-over-box">
            <UploadCloud size={48} className="animate-bounce" />
            <h2 style={{ fontSize: '20px', fontWeight: 700, fontFamily: 'var(--font-title)' }}>
              Drop APK file here to install
            </h2>
            <p style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
              Webdroid will automatically install it onto the Redroid instance.
            </p>
          </div>
        </div>
      )}

      {/* Top Header Cockpit Navigation */}
      <header className="app-header">
        <div className="logo-section">
          <div className="logo-shield">
            <Smartphone size={20} />
          </div>
          <span className="logo-title">Webdroid Console</span>
        </div>
        
        <div className="flex items-center gap-4">
          <button
            onClick={handleSyncClick}
            className="sidebar-btn"
            style={{ width: '38px', height: '38px' }}
            title="Force Sync Telemetry"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </header>

      {/* 3-Column Workspace Dashboard */}
      <div className="workspace">
        {/* Column 1: Action Controls Sidebar */}
        <aside className="control-sidebar">
          <button 
            onClick={() => setActiveTab('library')}
            className={`sidebar-btn ${activeTab === 'library' ? 'active' : ''}`}
            title="App Library"
          >
            <HardDrive size={18} />
          </button>
          <button 
            onClick={() => setActiveTab('upload')}
            className={`sidebar-btn ${activeTab === 'upload' ? 'active' : ''}`}
            title="Install APK"
          >
            <UploadCloud size={18} />
          </button>
          <button 
            onClick={() => setActiveTab('diagnostics')}
            className={`sidebar-btn ${activeTab === 'diagnostics' ? 'active' : ''}`}
            title="Diagnostics Log"
          >
            <Terminal size={18} />
          </button>
        </aside>

        {/* Column 2: Device Screen Viewport */}
        <main className="viewport-area">
          <DeviceViewport
            onFpsUpdate={setFps}
            onLatencyUpdate={setLatency}
            onStatusChange={setStreamStatus}
            onLog={log}
            refreshTrigger={refresh}
          />
        </main>

        {/* Column 3: Tabbed Panel Container */}
        <section className="panel-container">
          <div className="tabs-header">
            <button 
              onClick={() => setActiveTab('library')}
              className={`tab-trigger ${activeTab === 'library' ? 'active' : ''}`}
            >
              Library
            </button>
            <button 
              onClick={() => setActiveTab('upload')}
              className={`tab-trigger ${activeTab === 'upload' ? 'active' : ''}`}
            >
              Upload & Install
            </button>
            <button 
              onClick={() => setActiveTab('diagnostics')}
              className={`tab-trigger ${activeTab === 'diagnostics' ? 'active' : ''}`}
            >
              Console Logs
            </button>
          </div>

          <div className="panel-content">
            {activeTab === 'library' && (
              <AppLibrary refreshTrigger={refresh} onLog={log} />
            )}

            {activeTab === 'upload' && (
              <UploadZone onUploadSuccess={() => setRefresh(r => r + 1)} onLog={log} />
            )}

            {activeTab === 'diagnostics' && (
              <div className="flex-1 flex flex-col min-h-0">
                <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '12px' }}>
                  System Diagnostics console
                </h3>
                <div className="terminal-view">
                  {logs.map((line, index) => (
                    <div key={index} className={`terminal-line ${line.type}`}>
                      <span style={{ color: 'var(--text-muted)', marginRight: '8px' }}>[{line.time}]</span>
                      {line.text}
                    </div>
                  ))}
                  <div ref={terminalEndRef} />
                </div>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Cockpit Status Bar Bottom */}
      <StatusBar 
        fps={fps} 
        latency={latency} 
        streamStatus={streamStatus} 
        refreshTrigger={refresh}
        onLog={log}
      />
    </div>
  );
}

export default App;
