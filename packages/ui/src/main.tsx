import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import { IconContext } from '@phosphor-icons/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

const ICONS = { weight: 'regular', size: 16 } as const;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <IconContext.Provider value={ICONS}>
      <App />
    </IconContext.Provider>
  </StrictMode>,
);
