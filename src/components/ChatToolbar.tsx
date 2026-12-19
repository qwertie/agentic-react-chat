import React from 'react';

import { useChatConfig } from '../config.js';
import type { ThreadViewModel } from '../core/ThreadViewModel.js';
import { reactive } from '../reactivity.js';
import { cx } from '../styles.js';
import { t } from '../translation.js';

/** Props for `ChatToolbar`. */
export interface ChatToolbarProps {
    thread: ThreadViewModel;
    className?: string;
}

/** Buttons in the first row of the conversation (as `ThreadTranscriptProps.header`), at its top left
 *  and pinned there as it scrolls: they show or hide the BottomTray (if the view model has
 *  `terminals`) and the right sidebar. */
export const ChatToolbar = reactive(function ChatToolbar(p: ChatToolbarProps) {
    const thread = p.thread;
    const config = useChatConfig();
    const trayOpen = thread.isBottomTrayOpen;
    const isSidebarOpen = thread.panes.isOpen('right');
    return (
        <div className={cx('arc-chat-toolbar', p.className)}>
            <div className="arc-chat-toolbar-buttons">
                {thread.vm.terminals && renderToggle(trayOpen, trayOpen ? t('Hide terminal') : t('Show terminal'),
                    config.icons.bottomTray, () => thread.setBottomTrayOpen(!trayOpen))}
                {renderToggle(isSidebarOpen, isSidebarOpen ? t('Hide right sidebar') : t('Show right sidebar'),
                    config.icons.rightSidebar, () => thread.panes.setOpen('right', !isSidebarOpen))}
            </div>
        </div>
    );

    function renderToggle(pressed: boolean, label: string, icon: React.ReactNode, toggle: () => void) {
        return (
            <button type="button" className="arc-icon-btn" aria-pressed={pressed} aria-label={label} title={label}
                onClick={toggle}>
                {icon}
            </button>
        );
    }
});
