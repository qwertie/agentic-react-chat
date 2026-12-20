// Reactivity comes from @holders/core/react, so that ARC's components and the widgets they render
// share one adapter: state lives in `box`es (usually through `makeReactiveState`), and components
// wrapped with `reactive()` re-render when a box they read changes, with plain React, MobX
// (`agentic-react-chat/mobx`) or Legend-State (`agentic-react-chat/legend`).
import { installReactivityAdapter } from '@holders/core/react';

export {
    box, getReactivityAdapter, installReactivityAdapter, makeReactiveState, Observer, plainReactivityAdapter, reactive,
    runInAction, useComputed,
} from '@holders/core/react';
export type { ReactivityAdapter } from '@holders/core/react';

/** @deprecated Use `installReactivityAdapter` (or `initUi({ reactivity })` from `@holders/core/react`). */
export const setReactivityAdapter = installReactivityAdapter;
