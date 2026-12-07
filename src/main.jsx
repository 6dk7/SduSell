import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { SessionProvider } from './context/Session.jsx';
import { UIProvider } from './context/UI.jsx';
import { ChatProvider } from './context/Chat.jsx';
import { ThemeProvider } from './context/Theme.jsx';
import { LocaleProvider } from './i18n/index.jsx';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ThemeProvider>
      <LocaleProvider>
        <SessionProvider>
          <UIProvider>
            <ChatProvider><App /></ChatProvider>
          </UIProvider>
        </SessionProvider>
      </LocaleProvider>
    </ThemeProvider>
  </StrictMode>,
);
