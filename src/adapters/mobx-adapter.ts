/** A `ReactivityAdapter` backed by MobX (from `@loyc/hydral/mobx`). Install once at app startup:
 *
 *      import { installReactivityAdapter } from 'agentic-react-chat';
 *      import { mobxReactivityAdapter } from 'agentic-react-chat/mobx';
 *      installReactivityAdapter(mobxReactivityAdapter);
 */
export { mobxReactivityAdapter } from '@loyc/hydral/mobx';
