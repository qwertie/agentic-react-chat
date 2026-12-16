import React from 'react';

import { useChatConfig } from '../config.js';
import type { ChatController } from '../core/ChatController.js';
import { t } from '../i18n.js';
import { reactive, useWatched } from '../reactivity.js';
import { cx } from '../styles.js';

/** Props for `ChatToolbar`. */
export interface ChatToolbarProps {
    controller: ChatController;
    className?: string;
}

/** Buttons in the first row of the conversation (as `MessageListProps.header`), at its top left
 *  and pinned there as it scrolls: they show or hide the BottomTray (if the controller has
 *  `terminals`) and the right panel. */
export const ChatToolbar = reactive(function ChatToolbar(p: ChatToolbarProps) {
    const controller = useWatched(p.controller);
    const config = useChatConfig();
    const trayOpen = controller.bottomTrayOpen;
    const panelOpen = controller.rightPanelOpen;
    return (
        <div className={cx('arc-chat-toolbar', p.className)}>
            <div className="arc-chat-toolbar-buttons">
                {controller.terminals && renderToggle(trayOpen, trayOpen ? t('Hide terminal') : t('Show terminal'),
                    config.icons.bottomTray, () => controller.setBottomTrayOpen(!trayOpen))}
                {renderToggle(panelOpen, panelOpen ? t('Hide right panel') : t('Show right panel'),
                    config.icons.rightPanel, () => controller.setRightPanelOpen(!panelOpen))}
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
