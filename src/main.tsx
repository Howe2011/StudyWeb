import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';
import 'katex/dist/katex.min.css';

if (import.meta.env.PROD) {
  registerSW({
    immediate: false,
    onNeedReload() {
      // Never force-reload an active session; the update activates on the next visit.
    },
    onNeedRefresh() {
      // Keep the current session uninterrupted; waiting update applies on next open.
    },
  });
} else if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((regs) => Promise.all(regs.map((r) => r.unregister())))
    .catch(() => {});
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary
    contextLabel="StudyWeb"
    onReset={() => window.location.reload()}
    resetLabel="Reload Page"
  >
    <App />
  </ErrorBoundary>
);
