import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'jsdom',
        include: ['src/**/*.test.{ts,tsx}'],
        setupFiles: ['../src/tests/setup.ts'],
    },
    resolve: {
        alias: { 'agentic-react-chat': fileURLToPath(new URL('../src/index.ts', import.meta.url)) },
    },
    server: { fs: { allow: ['..'] } },
});
