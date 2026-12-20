import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { configDefaults, defineConfig, type TestProjectInlineConfiguration } from 'vitest/config';

const entryPoint = fileURLToPath(new URL('src/index.ts', import.meta.url));
const alias = existsSync(entryPoint)
    ? {
        'agentic-react-chat/web-sandbox': fileURLToPath(new URL('src/plugins/browser-workspace.ts', import.meta.url)),
        'agentic-react-chat/legend': fileURLToPath(new URL('src/adapters/legend-adapter.ts', import.meta.url)),
        'agentic-react-chat/mobx': fileURLToPath(new URL('src/adapters/mobx-adapter.ts', import.meta.url)),
        'agentic-react-chat': fileURLToPath(new URL('src/index.ts', import.meta.url)),
    }
    : {};
const nativeTests = 'src/tests/native/**/*.test.{ts,tsx}';

export default defineConfig({
    test: {
        projects: [
            {
                extends: true,
                test: {
                    name: 'html',
                    environment: 'jsdom',
                    include: ['src/**/*.test.{ts,tsx}'],
                    exclude: [...configDefaults.exclude, nativeTests],
                    setupFiles: ['src/tests/setup.ts'],
                },
            },
            ...makeNativeProjectIfInstalled(),
        ],
    },
    resolve: { alias },
});

/** The React Native head's tests, which run with react-native-web in jsdom, as in holders. They
 *  need the devDependencies `@holders/native` and `react-native-web`, which `npm run testpack`
 *  leaves out, so the project exists only where they are installed. */
function makeNativeProjectIfInstalled(): TestProjectInlineConfiguration[] {
    const require = createRequire(import.meta.url);
    try {
        require.resolve('@holders/native');
        require.resolve('react-native-web');
    } catch {
        return [];
    }
    return [{
        extends: true,
        resolve: {
            // react-native-svg's web components import resolveAssetUri without a platform suffix.
            extensions: ['.web.js', '.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'],
            alias: [
                { find: /^react-native$/, replacement: 'react-native-web' },
                { find: /^react-native-svg$/, replacement: 'react-native-svg/lib/module/elements.web.js' },
            ],
        },
        test: {
            name: 'native',
            environment: 'jsdom',
            include: [nativeTests],
            setupFiles: ['src/tests/native/setup.ts'],
            // Vite must resolve these packages' own imports of react-native with the aliases above.
            server: { deps: { inline: ['@holders/native', 'react-native-svg'] } },
        },
    }];
}
