import React, { useId } from 'react';

import { useChatConfig } from '../config.js';
import type { ChatController } from '../core/ChatController.js';
import { t } from '../i18n.js';
import { reactive, useWatched } from '../reactivity.js';
import { cx } from '../styles.js';

/** Props for `PanelMenu`. */
export interface FreshRightSidebarMenuProps {
    controller: ChatController;
    className?: string;
}

/** What the right panel offers when it has no tabs: the selected conversation's subagents, and a
 *  new terminal (if the controller has `terminals`). */
export const FreshRightSidebarMenu = reactive(function FreshRightSidebarMenu(p: FreshRightSidebarMenuProps) {
    const controller = useWatched(p.controller);
    const config = useChatConfig();
    const headingId = useId();
    const threadId = controller.activeThreadId;
    const subagents = threadId === undefined ? [] : controller.getSubagents(threadId);
    const isEmpty = subagents.length === 0 && !controller.terminals;
    return (
        <div className={cx('arc-panel-menu', p.className)}>
            {subagents.length > 0 && (
                <div className="arc-panel-menu-group" role="group" aria-labelledby={headingId}>
                    <div className="arc-panel-menu-heading" id={headingId}>{t('Subagent:')}</div>
                    {subagents.map(meta => (
                        <button key={meta.id} type="button" className="arc-panel-menu-item"
                            onClick={() => void controller.openSubagent(meta.id)}>
                            {meta.title}
                        </button>
                    ))}
                </div>
            )}
            {controller.terminals && (
                <button type="button" className="arc-panel-menu-item" onClick={() => controller.openTerminalTab()}>
                    {config.icons.bottomTray}
                    {t('Open terminal')}
                </button>
            )}
            {isEmpty && <div className="arc-panel-menu-empty">{t('Nothing to show here yet.')}</div>}
        </div>
    );
});
