// Reactivity comes from @loyc/hydral/react, so that ARC's components and the widgets they render
// share one adapter: state lives in `box`es (usually through `makeReactiveState`), and components
// wrapped with `reactive()` re-render when a box they read changes, with plain React, MobX
// (`agentic-react-chat/mobx`) or Legend-State (`agentic-react-chat/legend`).
import {
    dummyReactivityAdapter, getReactivityAdapter, installReactivityAdapter, simpleReactivityAdapter,
} from '@loyc/hydral/react';

export {
    box, getReactivityAdapter, installReactivityAdapter, makeReactiveState, Observer, reactive, runInAction,
    simpleReactivityAdapter, useComputed,
} from '@loyc/hydral/react';
export type { ReactivityAdapter } from '@loyc/hydral/react';

// ARC's components need an adapter that tracks boxes, which Hydral's default does not, so that apps that
// don't choose one get the simple one. Adapters that the app installs before or after this win.
if (getReactivityAdapter() === dummyReactivityAdapter) {
    installReactivityAdapter(simpleReactivityAdapter);
}

/** @deprecated Use `installReactivityAdapter` (or `initUi({ reactivity })` from `@loyc/hydral/react`). */
export const setReactivityAdapter = installReactivityAdapter;
