import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Global tokens and controls first, so each screen's stylesheet can refine them.
import './styles.css';
import { App } from './App';
import { installUnloadGuard } from './lib/draft';
import { installErrorReporting } from './lib/error-reporting';

installErrorReporting();
installUnloadGuard();

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
