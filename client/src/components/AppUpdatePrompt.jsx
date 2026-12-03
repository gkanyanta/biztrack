import { useRegisterSW } from 'virtual:pwa-register/react';
import { FiRefreshCw, FiX } from 'react-icons/fi';

const HOUR = 60 * 60 * 1000;

// Registers the app's service worker, and when a new version has been deployed, says so and lets
// the person switch to it. Nothing reloads by itself, so a sale half-typed is never lost. A phone
// that keeps Biztrack open all day still checks for a new version every hour.
export default function AppUpdatePrompt() {
  const { needRefresh: [needRefresh, setNeedRefresh], updateServiceWorker } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (registration) setInterval(() => { registration.update().catch(() => {}); }, HOUR);
    },
  });
  if (!needRefresh) return null;
  return (
    <div className="fixed bottom-20 lg:bottom-4 left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-2rem)] max-w-sm bg-slate-900 text-white rounded-xl shadow-lg px-4 py-3 flex items-center gap-3 text-sm">
      <FiRefreshCw className="shrink-0" />
      <span className="flex-1">A new version of Biztrack is ready.</span>
      <button onClick={() => updateServiceWorker(true)} className="px-3 py-1.5 bg-white text-slate-900 rounded-lg font-medium">Update</button>
      <button onClick={() => setNeedRefresh(false)} aria-label="Later" className="p-1 text-slate-300 hover:text-white"><FiX /></button>
    </div>
  );
}
