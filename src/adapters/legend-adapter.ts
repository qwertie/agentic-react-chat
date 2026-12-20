import { batch, observable } from '@legendapp/state';
import { observer } from '@legendapp/state/react';
import type { AnyComponent, ReactivityAdapter } from '@holders/core/react';
import type { ReactNode } from 'react';

/** A `ReactivityAdapter` backed by `@legendapp/state`. Install once at app startup:
 *
 *      import { installReactivityAdapter } from 'agentic-react-chat';
 *      import { legendReactivityAdapter } from 'agentic-react-chat/legend';
 *      installReactivityAdapter(legendReactivityAdapter);
 */
export const legendReactivityAdapter: ReactivityAdapter = {
    observer: <F extends AnyComponent>(component: F) => {
        const render: (props: never) => ReactNode = component;
        // Legend's `observer` returns a component that takes F's props, but TypeScript cannot see that
        return observer((props: object) => render(props as never)) as unknown as F;
    },
    runInAction: fn => batch(fn),
    computed: fn => ({ get: fn }),
    box: <T>(value: T) => {
        // Legend tracks a version number, so that values are compared by identity, not deeply
        let current = value;
        const version = observable(0);
        return {
            get: () => {
                version.get();
                return current;
            },
            set: (next: T) => {
                if (!Object.is(next, current)) {
                    current = next;
                    version.set(version.peek() + 1);
                }
            },
        };
    },
};
