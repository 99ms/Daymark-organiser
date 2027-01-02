import { useState } from 'react';
import { installDaymark, useAppPlatform } from '../utils/appPlatform';

export function PlatformNotice() {
  const { online, updateReady } = useAppPlatform();
  return <div className="platform-notice" role="status">
    {!online && <p>Offline. Workspace changes are saved on this device.</p>}
    {updateReady && <p>Update ready. Save any open edits, then close all Daymark tabs and windows and reopen the app.</p>}
  </div>;
}

const offlineLabels = {
  checking: 'Checking offline access…',
  preparing: 'Preparing offline access…',
  ready: 'Daymark is ready to open offline on this device.',
  unavailable: 'Offline access is unavailable. Reopen Daymark online in a supported browser to retry.',
};

export function PlatformSettings() {
  const { installed, canInstall, offline } = useAppPlatform();
  const [error, setError] = useState('');
  return <section className="management-card" aria-labelledby="offline-settings-title">
    <h3 id="offline-settings-title">Install and use offline</h3>
    <p role="status">{offlineLabels[offline]}</p>
    {installed ? <p>Daymark is installed.</p> : canInstall ?
      <div className="management-actions">
        <button type="button" className="btn btn-primary" onClick={() => {
          setError('');
          void installDaymark().catch(() => setError('Could not open the install prompt. Try your browser’s install option.'));
        }}>Install Daymark</button>
      </div> : <p>Open your browser menu and look for Install or Add to Home Screen.</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
