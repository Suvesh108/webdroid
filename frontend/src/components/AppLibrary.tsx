import React, { useState, useEffect } from 'react';
import { Play, Trash2, Smartphone, Search, Loader } from 'lucide-react';

interface AppItem {
  packageName: string;
  appLabel: string;
  hasIcon: boolean;
}

interface AppLibraryProps {
  refreshTrigger: number;
  onLog: (line: string, type?: 'info' | 'warn' | 'error' | 'success') => void;
}

export const AppLibrary: React.FC<AppLibraryProps> = ({ refreshTrigger, onLog }) => {
  const [apps, setApps] = useState<AppItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const fetchApps = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/apps');
      if (res.ok) {
        const data = await res.json();
        setApps(data);
        onLog(`Fetched ${data.length} installed third-party apps from package manager.`, 'info');
      } else {
        const errData = await res.json();
        setError(errData.error || 'Failed to scan device packages.');
        onLog(`Package scan failed: ${errData.error}`, 'error');
      }
    } catch (e) {
      setError('Connection to bridge server failed.');
      onLog('Connection to bridge server failed during package query.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchApps();
  }, [refreshTrigger]); // eslint-disable-line

  const handleLaunch = async (e: React.MouseEvent, packageName: string) => {
    e.stopPropagation();
    onLog(`Launching app activity: ${packageName}...`, 'info');
    try {
      const res = await fetch(`/api/apps/${packageName}/launch`, { method: 'POST' });
      if (res.ok) {
        onLog(`Launch command successfully completed for ${packageName}.`, 'success');
      } else {
        onLog(`Failed to launch ${packageName}.`, 'error');
      }
    } catch (e) {
      onLog(`Launch request error: ${e}`, 'error');
    }
  };

  const handleUninstall = async (e: React.MouseEvent, packageName: string) => {
    e.stopPropagation();
    if (!confirm(`Are you sure you want to uninstall ${packageName}?`)) return;

    onLog(`Requesting uninstallation for package: ${packageName}...`, 'warn');
    setApps(prev => prev.filter(app => app.packageName !== packageName));
    
    try {
      const res = await fetch(`/api/apps/${packageName}`, { method: 'DELETE' });
      if (res.ok) {
        onLog(`Successfully uninstalled ${packageName}.`, 'success');
      } else {
        onLog(`Uninstall command failed for ${packageName}.`, 'error');
        fetchApps();
      }
    } catch (e) {
      onLog(`Uninstall request error: ${e}`, 'error');
      fetchApps();
    }
  };

  // Filter apps by search query
  const filteredApps = apps.filter(app =>
    app.appLabel.toLowerCase().includes(searchQuery.toLowerCase()) ||
    app.packageName.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Search Input */}
      <div 
        className="flex items-center gap-3 px-3 py-2.5 mb-4 rounded-xl"
        style={{
          background: 'rgba(255, 255, 255, 0.02)',
          border: '1px solid var(--border-subtle)'
        }}
      >
        <Search size={16} className="text-slate-500" />
        <input
          type="text"
          placeholder="Search apps..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="bg-transparent border-none text-xs w-full text-slate-200"
          style={{ outline: 'none' }}
        />
        {apps.length > 0 && (
          <span style={{ fontSize: '10px', color: 'var(--text-secondary)', fontWeight: 600 }}>
            {filteredApps.length}/{apps.length}
          </span>
        )}
      </div>

      {loading ? (
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="flex flex-col items-center gap-3 text-slate-500">
            <Loader className="animate-spin" size={20} />
            <span style={{ fontSize: '12px' }}>Querying package lists...</span>
          </div>
        </div>
      ) : error ? (
        <div className="flex-1 flex items-center justify-center p-4 text-center">
          <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>{error}</p>
        </div>
      ) : filteredApps.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center border border-dashed border-slate-800 rounded-2xl">
          <Smartphone className="text-slate-600 mb-2" size={32} />
          <p style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-secondary)' }}>
            No applications match filter
          </p>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-2.5">
          {filteredApps.map((app) => (
            <div
              key={app.packageName}
              onClick={(e) => handleLaunch(e, app.packageName)}
              className="premium-app-card"
            >
              <div className="app-card-icon">
                {app.hasIcon ? (
                  <img
                    src={`/icons/${app.packageName}.png?t=${refreshTrigger}`}
                    alt={app.appLabel}
                    style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                  />
                ) : (
                  <Smartphone className="text-violet-400" size={20} />
                )}
              </div>

              <div className="app-card-details">
                <h4 className="app-card-title">{app.appLabel}</h4>
                <p className="app-card-package">{app.packageName}</p>
              </div>

              <div className="app-card-actions">
                <button
                  onClick={(e) => handleLaunch(e, app.packageName)}
                  className="action-btn-small"
                  title="Launch Application"
                >
                  <Play size={12} fill="currentColor" />
                </button>
                <button
                  onClick={(e) => handleUninstall(e, app.packageName)}
                  className="action-btn-small delete"
                  title="Uninstall App"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
