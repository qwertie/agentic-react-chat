import '@xterm/xterm/css/xterm.css';
import 'agentic-react-chat/chat.css';
import './demo.css';

import { initUi } from '@holders/core/react';
import { htmlHead } from '@holders/html';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { DemoApp, loadSettings } from './DemoApp.js';

// ARC renders through the @holders widget registries, which the HTML head fills
initUi({ heads: htmlHead });

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <DemoApp initialSettings={await loadSettings()} />
    </StrictMode>,
);
