import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { LandingPage } from './components/LandingPage';
import { isTauriRuntime } from './lib/tauriBridge';

function shouldOpenStudio(): boolean {
  if (isTauriRuntime()) return true;
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('window') === 'output' || params.get('app') === '1';
}

function Root() {
  const [studioMode, setStudioMode] = useState<boolean>(shouldOpenStudio);

  useEffect(() => {
    const onPopState = () => {
      setStudioMode(shouldOpenStudio());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const launchStudio = () => {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('app', '1');
      window.history.pushState({}, '', url.toString());
      window.scrollTo({ top: 0 });
    }
    setStudioMode(true);
  };

  if (studioMode) {
    return <App />;
  }

  return <LandingPage onLaunchStudio={launchStudio} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>
);
