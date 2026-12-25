/// <reference types="vite/client" />
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/themes.css';
import App from './App';
import { registerOfflinePwa } from './lib/offlinePwa';

if (import.meta.env.PROD) registerOfflinePwa()?.catch(() => { /* Online use remains available. */ });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
