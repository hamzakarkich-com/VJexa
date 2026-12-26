import { lazy, StrictMode, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { ErrorBoundary } from './components/ErrorBoundary';
import { isCapacitorRuntime, isOutputWindow, isTauriRuntime } from './lib/tauriBridge';

const App = lazy(() => import('./App.tsx'));
const MobileStudio = lazy(() =>
  import('./components/MobileStudio').then((module) => ({
    default: module.MobileStudio,
  }))
);
const RemoteOutputWindow = lazy(() =>
  import('./components/RemoteOutputWindow').then((module) => ({
    default: module.RemoteOutputWindow,
  }))
);
const LandingPage = lazy(() =>
  import('./components/LandingPage').then((module) => ({ default: module.LandingPage }))
);
const PrivacyPage = lazy(() =>
  import('./components/PrivacyPage').then((module) => ({ default: module.PrivacyPage }))
);

type AppRoute = 'landing' | 'privacy' | 'studio' | 'mobile';

function resolveRoute(): AppRoute {
  if (isCapacitorRuntime()) return 'mobile';
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('mobile') === '1') return 'mobile';
  }
  if (isTauriRuntime()) return 'studio';
  if (typeof window === 'undefined') return 'landing';
  const params = new URLSearchParams(window.location.search);
  if (params.get('app') === '1') return 'studio';
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  if (pathname === '/privacy' || params.get('page') === 'privacy') {
    return 'privacy';
  }
  return 'landing';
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
  const [route, setRoute] = useState<AppRoute>(resolveRoute);

  useEffect(() => {
    const onPopState = () => {
      setRoute(resolveRoute());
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

  const navigate = (nextRoute: AppRoute, path: string) => {
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.scrollTo({ top: 0 });
    }
    setRoute(nextRoute);
  };

  const launchStudio = () => navigate('studio', '/?app=1');
  const openPrivacy = () => navigate('privacy', '/privacy');
  const goHome = () => navigate('landing', '/');

  return (
    <ErrorBoundary title="VJexa hit an unexpected error">
      <Suspense fallback={<ViewFallback />}>
        {route === 'mobile' ? (
          <MobileStudio onSwitchToDesktop={isCapacitorRuntime() ? undefined : launchStudio} />
        ) : route === 'studio' ? (
          <App />
        ) : route === 'privacy' ? (
          <PrivacyPage onBackHome={goHome} />
        ) : (
          <LandingPage onLaunchStudio={launchStudio} onOpenPrivacy={openPrivacy} />
        )}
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
