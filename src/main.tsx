import { lazy, StrictMode, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { ErrorBoundary } from './components/ErrorBoundary';
import { isOutputWindow, isTauriRuntime } from './lib/tauriBridge';

const App = lazy(() => import('./App.tsx'));
const RemoteOutputWindow = lazy(() =>
  import('./components/RemoteOutputWindow').then((module) => ({
    default: module.RemoteOutputWindow,
  }))
);
const LandingPage = lazy(() =>
  import('./components/LandingPage').then((module) => ({ default: module.LandingPage }))
);

function shouldOpenStudio(): boolean {
  if (isTauriRuntime()) return true;
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('app') === '1';
}

function ViewFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-vj-surface text-vj-text">
      <div className="flex items-center gap-3 text-sm font-medium tracking-wide text-vj-text-muted">
        <img
          src="/assets/logo.png"
          alt="VJexa"
          className="h-7 w-7 rounded-md opacity-90"
        />
        <span>Loading VJexa…</span>
      </div>
    </div>
  );
}

function Root() {
  const [outputMode] = useState<boolean>(isOutputWindow);
  const [studioMode, setStudioMode] = useState<boolean>(shouldOpenStudio);

  useEffect(() => {
    const onPopState = () => {
      setStudioMode(shouldOpenStudio());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (outputMode) {
    return (
      <ErrorBoundary title="Output window stopped unexpectedly">
        <Suspense fallback={<div className="fixed inset-0 bg-black" />}>
          <RemoteOutputWindow />
        </Suspense>
      </ErrorBoundary>
    );
  }

  const launchStudio = () => {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('app', '1');
      window.history.pushState({}, '', url.toString());
      window.scrollTo({ top: 0 });
    }
    setStudioMode(true);
  };

  return (
    <ErrorBoundary title="VJexa hit an unexpected error">
      <Suspense fallback={<ViewFallback />}>
        {studioMode ? <App /> : <LandingPage onLaunchStudio={launchStudio} />}
      </Suspense>
    </ErrorBoundary>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <Root />
    </ErrorBoundary>
  </StrictMode>
);
