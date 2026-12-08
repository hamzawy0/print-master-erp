import '@fontsource/cairo/400.css';
import '@fontsource/cairo/600.css';
import '@fontsource/cairo/700.css';
import '@fontsource/cairo/800.css';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-sans-arabic/700.css';

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import { ActivationGate } from './components/ActivationGate.tsx';
import { WelcomeSplash } from './components/WelcomeSplash.tsx';
import { CustomizationProvider } from './lib/customization.tsx';
import { UndoDeleteProvider } from './lib/undoDelete.tsx';
import './index.css';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <CustomizationProvider>
      <UndoDeleteProvider>
        <WelcomeSplash />
        <ActivationGate>
          <App />
        </ActivationGate>
      </UndoDeleteProvider>
    </CustomizationProvider>
  </React.StrictMode>
);
