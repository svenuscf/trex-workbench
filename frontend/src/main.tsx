import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/tokens.css';
import './styles/workbench.css';

const savedTheme = localStorage.getItem('trex-theme');
document.documentElement.dataset.theme = savedTheme === 'light' ? 'light' : 'dark';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
