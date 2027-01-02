import { useSyncExternalStore } from 'react';

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface PlatformStatus {
  online: boolean;
  installed: boolean;
  canInstall: boolean;
  updateReady: boolean;
  offline: 'checking' | 'preparing' | 'ready' | 'unavailable';
}

let status: PlatformStatus = {
  online: true, installed: false, canInstall: false, updateReady: false, offline: 'checking',
};
let installPrompt: InstallPrompt | undefined;
const subscribers = new Set<() => void>();

function publish(change: Partial<PlatformStatus>) {
  if (Object.entries(change).every(([key, value]) => status[key as keyof PlatformStatus] === value)) return;
  status = { ...status, ...change };
  for (const subscriber of subscribers) subscriber();
}

function subscribe(subscriber: () => void) {
  subscribers.add(subscriber);
  return () => { subscribers.delete(subscriber); };
}

export function useAppPlatform() {
  return useSyncExternalStore(subscribe, () => status);
}

export async function installDaymark() {
  if (!installPrompt) return;
  const prompt = installPrompt;
  installPrompt = undefined;
  publish({ canInstall: false });
  const { outcome } = await prompt.prompt();
  if (outcome === 'accepted') publish({ installed: true });
}

function observeWorker(registration: ServiceWorkerRegistration) {
  const observeUpdate = () => {
    const update = registration.installing;
    function refresh() {
      const ready = registration.active?.state === 'activated' || registration.active?.state === 'activating';
      publish({ offline: ready ? 'ready' : update?.state === 'redundant' ? 'unavailable' : 'preparing',
        updateReady: ready && Boolean(registration.waiting) });
    }
    update?.addEventListener('statechange', refresh);
    registration.active?.addEventListener('statechange', refresh, { once: true });
    refresh();
  };
  registration.addEventListener('updatefound', observeUpdate);
  observeUpdate();
}

export function startAppPlatform() {
  const displayMode = window.matchMedia('(display-mode: standalone)');
  const updateOnline = () => publish({ online: navigator.onLine });
  const updateDisplay = () => {
    const installed = displayMode.matches || ('standalone' in navigator && navigator.standalone === true);
    if (installed) installPrompt = undefined;
    publish({ installed: status.installed || installed, canInstall: Boolean(installPrompt) });
  };
  updateOnline();
  updateDisplay();
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  displayMode.addEventListener('change', updateDisplay);
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
    publish({ offline: 'unavailable' });
    return;
  }
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    if (status.installed) return;
    installPrompt = event as InstallPrompt;
    publish({ canInstall: true });
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = undefined;
    publish({ canInstall: false, installed: true });
  });
  const register = () => {
    if (navigator.serviceWorker.controller?.state === 'activated') publish({ offline: 'ready' });
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' })
      .then(observeWorker, () => {
        if (!navigator.serviceWorker.controller) publish({ offline: 'unavailable' });
      });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}
