import '@xterm/xterm/css/xterm.css';
import 'agentic-react-chat/chat.css';
import './demo.css';

import { initUi } from '@loyc/hydral/react';
import { htmlHead } from '@loyc/hydral-html';
import { connectEngine } from 'agentic-react-chat';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { API_PATHS } from '../shared/api.js';
import { DemoApp } from './DemoApp.js';

// ARC renders through the Hydral widget registries, which the HTML head fills
initUi({ heads: htmlHead });

const [engine, settings] = await Promise.all([
    connectEngine({ url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${API_PATHS.engine}` }),
    fetch(API_PATHS.settings).then(res => res.json()),
]);

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <DemoApp engine={engine} initialSettings={settings} />
    </StrictMode>,
);
