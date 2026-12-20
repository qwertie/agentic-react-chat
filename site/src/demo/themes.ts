import { autoTheme, defaultMetrics, lightColors, type ChatTheme } from 'agentic-react-chat';

import type { ThemeId } from './demo-settings.js';

/** A warm, bookish light theme: cream paper, ink text and a serif face. */
const paperTheme: ChatTheme = {
    ...lightColors,
    ...defaultMetrics,
    background: '#f6f0e4',
    surface: '#fffaf0',
    surfaceElevated: '#fffdf7',
    surfaceSubtle: '#efe6d4',
    border: '#e2d6bf',
    borderStrong: '#cdbb9a',
    text: '#2b2118',
    textMuted: '#7a6a55',
    accent: '#a4471f',
    accentSoft: 'rgba(164, 71, 31, 0.12)',
    accentText: '#fffaf0',
    userBubbleBg: '#f1e4cc',
    userBubbleText: '#2b2118',
    codeBg: '#efe6d4',
    contextBarBg: '#e2d6bf',
    fontFamily: "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif",
    fontSize: '16px',
    radius: '4px',
    radiusSm: '3px',
};

/** A neon night: deep purple, hot pink and cyan. */
const synthwaveTheme: ChatTheme = {
    ...defaultMetrics,
    colorScheme: 'dark',
    background: '#1a1033',
    surface: '#22153f',
    surfaceElevated: '#2c1b52',
    surfaceSubtle: '#281a4a',
    border: '#3d2a6b',
    borderStrong: '#5b3f9a',
    text: '#f5e9ff',
    textMuted: '#b79ce0',
    accent: '#ff3cac',
    accentSoft: 'rgba(255, 60, 172, 0.18)',
    accentText: '#1a1033',
    userBubbleBg: 'linear-gradient(135deg, #3b1e6e, #5a1f6b)',
    userBubbleText: '#fff3fb',
    codeBg: '#140b29',
    danger: '#ff5c7a',
    warning: '#ffd166',
    warningBg: 'rgba(255, 209, 102, 0.14)',
    tip: '#2de2e6',
    tipBg: 'rgba(45, 226, 230, 0.12)',
    ok: '#7cff9b',
    question: '#2de2e6',
    contextBarBg: '#3d2a6b',
    repeatBg: 'rgba(255, 209, 102, 0.08)',
    selectionMatchBg: 'rgba(45, 226, 230, 0.2)',
    housekeepingOpenBg: 'rgba(255, 209, 102, 0.22)',
    housekeepingConfirmedBg: 'rgba(124, 255, 155, 0.16)',
    draftPromptBg: 'rgba(255, 60, 172, 0.1)',
    overhangShadow: '-8px 0 28px rgba(255, 60, 172, 0.25)',
    radius: '14px',
    radiusSm: '9px',
};

/** The demo's themes, by id. */
export const DEMO_THEMES: Readonly<Record<ThemeId, ChatTheme>> = {
    auto: autoTheme,
    paper: paperTheme,
    synthwave: synthwaveTheme,
};

/** Whether `id` looks dark right now (Auto follows the browser). */
export function isDarkTheme(id: ThemeId): boolean {
    return id === 'synthwave' || (id === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
}
