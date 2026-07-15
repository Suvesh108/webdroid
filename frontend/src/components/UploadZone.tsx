import React, { useState, useRef } from 'react';
import { Upload, FileCode, CheckCircle, AlertCircle, Loader } from 'lucide-react';

interface AppMetadata {
  packageName: string;
  appLabel: string;
  launcherActivity: string | null;
  hasIcon: boolean;
}

interface UploadZoneProps {
  onUploadSuccess: () => void;
  onLog: (line: string, type?: 'info' | 'warn' | 'error' | 'success') => void;
}

export const UploadZone: React.FC<UploadZoneProps> = ({ onUploadSuccess, onLog }) => {
  const [dragActive, setDragActive] = useState(false);
  const [status, setStatus] = useState<'idle' | 'uploading' | 'installing' | 'success' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [uploadedApp, setUploadedApp] = useState<AppMetadata | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      const file = e.dataTransfer.files[0];
      if (file.name.endsWith('.apk')) {
        uploadFile(file);
      } else {
        showError('Invalid file type. Please upload an .apk file.');
      }
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      uploadFile(e.target.files[0]);
    }
  };

  const showError = (msg: string) => {
    setErrorMsg(msg);
    setStatus('error');
    onLog(msg, 'error');
    setTimeout(() => setStatus('idle'), 5000);
  };

  const uploadFile = (file: File) => {
    setStatus('uploading');
    setProgress(0);
    setErrorMsg('');
    setUploadedApp(null);
    onLog(`Starting upload for file: ${file.name} (${Math.round(file.size / 1024 / 1024 * 10) / 10} MB)...`, 'info');

    const formData = new FormData();
    formData.append('apk', file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/apk/upload', true);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const percent = Math.round((event.loaded / event.total) * 100);
        setProgress(percent);
        if (percent === 100) {
          setStatus('installing');
          onLog('File upload finished. Invoking ADB installation stream...', 'info');
        }
      }
    };

    xhr.onload = () => {
      if (xhr.status === 200) {
        try {
          const res = JSON.parse(xhr.responseText);
          setUploadedApp(res);
          setStatus('success');
          onLog(`App ${res.appLabel} (${res.packageName}) successfully installed on redroid.`, 'success');
          onUploadSuccess();
          setTimeout(() => setStatus('idle'), 6000);
        } catch (e) {
          showError('Failed to parse installation response.');
        }
      } else {
        try {
          const errRes = JSON.parse(xhr.responseText);
          showError(errRes.error || 'Installation failed.');
        } catch (e) {
          showError(`Server error (${xhr.status})`);
        }
      }
    };

    xhr.onerror = () => {
      showError('Network error occurred during upload.');
    };

    xhr.send(formData);
  };

  React.useEffect(() => {
    const handleGlobalDrop = (e: Event) => {
      const file = (e as CustomEvent).detail as File;
      if (file) uploadFile(file);
    };
    window.addEventListener('globalApkDrop', handleGlobalDrop);
    return () => window.removeEventListener('globalApkDrop', handleGlobalDrop);
  }, []);

  const triggerFileSelect = () => {
    fileInputRef.current?.click();
  };

  return (
    <div className="flex flex-col gap-4 flex-1 justify-center">
      <div
        className={`glass-effect flex flex-col items-center justify-center p-8 text-center cursor-pointer transition-all duration-300 ${
          dragActive ? 'bg-violet-950/20' : ''
        }`}
        style={{
          borderStyle: dragActive ? 'solid' : 'dashed',
          borderWidth: '2px',
          borderColor: dragActive ? 'var(--primary)' : 'var(--border-subtle)',
          minHeight: '220px',
          borderRadius: '24px',
          boxShadow: dragActive ? '0 0 20px rgba(124, 58, 237, 0.15)' : 'none'
        }}
        onDragEnter={handleDrag}
        onDragOver={handleDrag}
        onDragLeave={handleDrag}
        onDrop={handleDrop}
        onClick={status === 'idle' ? triggerFileSelect : undefined}
      >
        <input
          type="file"
          accept=".apk"
          ref={fileInputRef}
          onChange={handleFileChange}
          style={{ display: 'none' }}
        />

        {status === 'idle' && (
          <div className="flex flex-col items-center gap-3">
            <div className="p-3.5 bg-violet-950/20 rounded-2xl text-violet-400 border border-violet-800/10">
              <Upload size={24} />
            </div>
            <div className="flex flex-col gap-1">
              <p style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
                Drag & Drop APK here
              </p>
              <p style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                or click to browse from system files
              </p>
            </div>
          </div>
        )}

        {status === 'uploading' && (
          <div className="flex flex-col items-center gap-4 w-full px-4">
            <Loader className="animate-spin text-violet-400" size={24} />
            <div className="w-full flex flex-col gap-2">
              <div className="flex justify-between text-xs font-semibold text-slate-400">
                <span>Uploading...</span>
                <span>{progress}%</span>
              </div>
              <div className="w-full bg-slate-900 rounded-full h-1.5 overflow-hidden">
                <div
                  className="bg-violet-500 h-full transition-all duration-200"
                  style={{ width: `${progress}%`, boxShadow: '0 0 8px var(--primary)' }}
                ></div>
              </div>
            </div>
          </div>
        )}

        {status === 'installing' && (
          <div className="flex flex-col items-center gap-3">
            <Loader className="animate-spin text-violet-400" size={24} style={{ animationDuration: '1s' }} />
            <div className="flex flex-col gap-1">
              <p style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
                ADB Stream Installation...
              </p>
              <p style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                Injecting package bytes into device
              </p>
            </div>
          </div>
        )}

        {status === 'success' && (
          <div className="flex flex-col items-center gap-3">
            <div className="p-2.5 bg-emerald-950/20 rounded-2xl text-emerald-400 border border-emerald-800/10">
              <CheckCircle size={28} />
            </div>
            <p style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
              Successfully Installed
            </p>
          </div>
        )}

        {status === 'error' && (
          <div className="flex flex-col items-center gap-3 px-4">
            <div className="p-2.5 bg-rose-950/20 rounded-2xl text-rose-400 border border-rose-800/10">
              <AlertCircle size={28} />
            </div>
            <p style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
              {errorMsg}
            </p>
            <p style={{ fontSize: '10px', color: 'var(--text-secondary)' }}>
              Click to retry upload
            </p>
          </div>
        )}
      </div>

      {uploadedApp && status === 'success' && (
        <div
          className="glass-effect p-4 flex items-center gap-4 transition-all"
          style={{
            borderLeft: '3px solid var(--color-success)',
            background: 'rgba(16, 185, 129, 0.03)',
            borderRadius: '16px'
          }}
        >
          <div className="app-card-icon">
            {uploadedApp.hasIcon ? (
              <img
                src={`/icons/${uploadedApp.packageName}.png?t=${Date.now()}`}
                alt={uploadedApp.appLabel}
                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
              />
            ) : (
              <FileCode className="text-violet-400" size={20} />
            )}
          </div>
          <div className="flex flex-col min-w-0 flex-1">
            <h4 style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {uploadedApp.appLabel}
            </h4>
            <p style={{ fontSize: '11px', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {uploadedApp.packageName}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
