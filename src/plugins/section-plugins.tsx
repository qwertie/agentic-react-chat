import React from 'react';

import { SettingToggle } from '../components/SettingControls.js';
import type { ChatController } from '../core/ChatController.js';
import { t } from '../i18n.js';
import type { ThreadMeta } from '../types.js';
import type { ThreadListPlugin, ThreadMenuItem } from './thread-list-plugin.js';

/** Key of the setting that turns on the Working section of `makeWorkingSectionPlugin`. */
export const GROUP_WORKING_SETTING = 'groupWorking';

/** Makes a `ThreadListPlugin` that settles threads, moving them to a Settled section, from the
 *  context menu or a button that replaces the status of a thread under the pointer. */
export function makeSettlePlugin(): ThreadListPlugin {
    return {
        id: 'settle',
        sections: [{
            id: 'settled', label: 'Settled', order: 200, priority: 200, includes: thread => !!thread.settled,
        }],
        getMenuItems: (thread, { controller }) => [makeSettleItem(thread, controller)],
        getCornerAction(thread, { controller }) {
            const item = makeSettleItem(thread, controller);
            return item.disabled ? undefined : item;
        },
    };

    function makeSettleItem(thread: ThreadMeta, controller: ChatController): ThreadMenuItem {
        return {
            label: thread.settled ? t('Unsettle') : t('Settle'),
            disabled: controller.isThreadBusy(thread.id),
            onSelect: () => void controller.setSettled(thread.id, !thread.settled),
        };
    }
}

/** Makes a `ThreadListPlugin` that archives threads, showing them (if the user chooses) in an
 *  Archived section. */
export function makeArchivePlugin(): ThreadListPlugin {
    return {
        id: 'archive',
        sections: [{
            id: 'archived', label: 'Archived', order: 400, priority: 400, includes: thread => !!thread.archived,
        }],
        getMenuItems: (thread, { controller }) => [{
            label: thread.archived ? t('Unarchive') : t('Archive'),
            disabled: controller.isThreadBusy(thread.id),
            onSelect: () => void controller.archiveThread(thread.id, !thread.archived),
        }],
        renderSettings: controller => (
            <SettingToggle key="archive" label={t('Show archived')} checked={controller.showArchived}
                onChange={checked => void controller.setShowArchived(checked)} />
        ),
    };
}

/** Makes a `ThreadListPlugin` that, if the user chooses, moves working and waiting threads to
 *  a Working section above the Settled one. */
export function makeWorkingSectionPlugin(): ThreadListPlugin {
    return {
        id: 'working-section',
        sections: [{
            id: 'working',
            label: 'Working',
            order: 100,
            priority: 300,
            hasHotkeys: true,
            includes: (thread, { controller }) => controller.getSetting(GROUP_WORKING_SETTING, false)
                && ['working', 'waiting'].includes(controller.getThreadStatus(thread.id) ?? ''),
        }],
        renderSettings: controller => (
            <SettingToggle key="working-section" label={t('Group working threads')}
                checked={controller.getSetting(GROUP_WORKING_SETTING, false)}
                onChange={checked => controller.setSetting(GROUP_WORKING_SETTING, checked)} />
        ),
    };
}
