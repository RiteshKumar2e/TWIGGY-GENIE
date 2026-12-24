import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { ApiError } from './lib/api';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2, refetchOnWindowFocus: false },
  },
});

// Dev-only labs: exist only in `vite dev` or a build with VITE_STREET_LAB=1; in a normal production
// build the condition is a constant false and neither lab is bundled.
// [rider] /street-lab shows the rider rig alone. [motion] ?streetlab runs the real engine on a recorded route.
const labs = import.meta.env.DEV || import.meta.env.VITE_STREET_LAB === '1';
if (labs && location.pathname === '/street-lab') {
  void import('./street/riderLab').then((m) => m.mountRiderLab(document.getElementById('root')!));
} else if (labs && new URLSearchParams(location.search).has('streetlab')) {
  void import('./street/lab/StreetLab').then((m) => m.mountStreetLab(document.getElementById('root')!));
} else
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
