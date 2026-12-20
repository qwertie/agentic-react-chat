import { batch, observable } from '@legendapp/state';
import { observer } from '@legendapp/state/react';
import type { AnyComponent, ReactivityAdapter } from '@holders/core/react';

/** A `ReactivityAdapter` backed by `@legendapp/state`. Install once at app startup:
 *
 *      import { installReactivityAdapter } from 'agentic-react-chat';
 *      import { legendReactivityAdapter } from 'agentic-react-chat/legend';
 *      installReactivityAdapter(legendReactivityAdapter);
 */
export const legendReactivityAdapter: ReactivityAdapter = {
    observer: observeComponent,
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

function observeComponent<F extends AnyComponent>(component: F): F;
function observeComponent(component: AnyComponent): AnyComponent {
    return observer((props: object) => component(props as never));
}
