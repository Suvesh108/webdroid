import React, { useState, useEffect } from 'react';
import { Shield, RefreshCw, Cpu, Wifi } from 'lucide-react';

interface StatusBarProps {
  fps: number;
  latency: number;
  streamStatus: 'disconnected' | 'connecting' | 'streaming' | 'error';
  refreshTrigger: number;
  onLog: (line: string, type?: 'info' | 'warn' | 'error' | 'success') => void;
}

interface DeviceStatus {
  containerState: string;
  adbState: string;
  deviceTarget: string;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  fps,
  latency,
  streamStatus,
  refreshTrigger,
  onLog
}) => {
  const [devStatus, setDevStatus] = useState<DeviceStatus | null>(null);
  const [loading, setLoading] = useState(false);

  const fetchDeviceStatus = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/device/status');
      if (res.ok) {
        const data = await res.json();
        setDevStatus(data);
        onLog(`Telemetry sync: Redroid is ${data.containerState}, ADB client is ${data.adbState}.`, 'info');
      }
    } catch (e) {
      onLog('Failed to fetch hardware status details.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDeviceStatus();
    const interval = setInterval(fetchDeviceStatus, 15000);
    return () => clearInterval(interval);
  }, [refreshTrigger]); // eslint-disable-line

  const getContainerStatusColor = (state: string) => {
    switch (state) {
      case 'running': return 'var(--color-success)';
      case 'paused': case 'restarting': return 'var(--color-warning)';
      default: return 'var(--color-error)';
    }
  };

  const getAdbStatusColor = (state: string) => {
    return state === 'connected' ? 'var(--color-success)' : 'var(--color-error)';
  };

  return (
    <div
      className="glass-effect py-3 px-6 flex items-center justify-between"
      style={{
        borderLeft: 'none',
        borderRight: 'none',
        borderBottom: 'none',
        fontSize: '11px',
        color: 'var(--text-secondary)',
        background: 'rgba(5, 8, 20, 0.95)',
        zIndex: 5,
        height: '48px',
        flexShrink: 0
      }}
    >
      <div className="flex items-center gap-6">
        {/* Container Status */}
        <div className="flex items-center gap-2">
          <span 
            className="pulsing-indicator"
            style={{ 
              backgroundColor: devStatus ? getContainerStatusColor(devStatus.containerState) : 'var(--text-muted)' 
            }}
          />
          <span>Engine: <strong style={{ color: 'var(--text-primary)', textTransform: 'capitalize' }}>
            {devStatus ? devStatus.containerState : 'offline'}
          </strong></span>
        </div>

        {/* ADB client status */}
        <div className="flex items-center gap-2">
          <span 
            className="pulsing-indicator"
            style={{ 
              backgroundColor: devStatus ? getAdbStatusColor(devStatus.adbState) : 'var(--text-muted)' 
            }}
          />
          <span>ADB Target: <strong style={{ color: 'var(--text-primary)', textTransform: 'capitalize' }}>
            {devStatus ? devStatus.adbState : 'offline'}
          </strong></span>
        </div>

        {/* Target Serial */}
        {devStatus && devStatus.adbState === 'connected' && (
          <div className="flex items-center gap-1.5 text-slate-500">
            <Shield size={12} />
            <span>{devStatus.deviceTarget}</span>
          </div>
        )}
      </div>

      <div className="flex items-center gap-6">
        {/* Stream metrics */}
        {streamStatus === 'streaming' && (
          <>
            <div className="flex items-center gap-1.5">
              <Cpu size={12} className="text-violet-400" />
              <span>FPS:</span>
              <strong style={{ color: fps > 20 ? 'var(--color-success)' : 'var(--color-warning)' }}>{fps}</strong>
            </div>
            <div className="flex items-center gap-1.5">
              <Wifi size={12} className="text-cyan-400" />
              <span>RTT Jitter:</span>
              <strong style={{ color: latency < 50 ? 'var(--color-success)' : 'var(--color-warning)' }}>{latency}ms</strong>
            </div>
          </>
        )}

        {/* Sync Button */}
        <button
          onClick={fetchDeviceStatus}
          disabled={loading}
          className="text-slate-500 hover:text-slate-200 disabled:opacity-50 transition-colors"
          style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center' }}
          title="Sync status"
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>
    </div>
  );
};
