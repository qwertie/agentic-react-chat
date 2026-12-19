import React, { type ReactNode } from 'react';

import { useChatConfig } from '../config.js';
import type { ArcViewModel } from '../core/ArcViewModel.js';
import type { ThreadListPlugin } from '../plugins/thread-list-plugin.js';
import { reactive } from '../reactivity.js';
import { makePartProps } from '../styles.js';
import { t } from '../translation.js';
import { SettingsToolbar } from './SettingsToolbar.js';
import { ThreadList } from './ThreadList.js';

/** Props for `LeftSidebar`. */
export interface LeftSidebarProps {
    vm: ArcViewModel;
    /** Add sections, menu items and statuses to the `ThreadList` (default:
     *  `makeDefaultThreadListPlugins()`). */
    plugins?: readonly ThreadListPlugin[];
    /** The toolbar at the bottom (default: a `SettingsToolbar` without a Settings button). */
    toolbar?: ReactNode;
    className?: string;
    style?: React.CSSProperties;
}

/** The sidebar of conversations: a search box and a New chat button above the `ThreadList`, and
 *  a toolbar (`SettingsToolbar`) below it. */
export const LeftSidebar = reactive(function LeftSidebar(p: LeftSidebarProps) {
    const vm = p.vm;
    const catalog = vm.catalog;
    const { icons } = useChatConfig();
    return (
        <aside {...makePartProps(p, 'arc-left-sidebar')} aria-label={t('Conversations')}>
            <div className="arc-left-sidebar-head">
                <input
                    className="arc-thread-search"
                    type="search"
                    value={catalog.searchQuery}
                    placeholder={t('Search chats...')}
                    aria-label={t('Search chats')}
                    onChange={e => void catalog.setSearchQuery(e.target.value)}
                />
                <button
                    type="button"
                    className="arc-icon-btn"
                    title={t('New chat')}
                    aria-label={t('New chat')}
                    onClick={() => void vm.newThread()}
                >
                    {icons.newChat}
                </button>
            </div>
            <ThreadList vm={vm} plugins={p.plugins} />
            {p.toolbar ?? <SettingsToolbar vm={vm} />}
        </aside>
    );
});
