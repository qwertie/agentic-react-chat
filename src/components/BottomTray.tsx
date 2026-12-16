import React from 'react';

import { useChatConfig } from '../config.js';
import type { ChatController } from '../core/ChatController.js';
import { t } from '../i18n.js';
import { reactive, useWatched } from '../reactivity.js';
import { cx } from '../styles.js';
import { TerminalView } from '../widgets/TerminalView.js';

/** Props for `BottomTray`. */
export interface BottomTrayProps {
    controller: ChatController;
    className?: string;
}

/** The area below the conversation (`ChatController.bottomTrayOpen`), which holds the selected
 *  conversation's terminal. */
export const BottomTray = reactive(function BottomTray(p: BottomTrayProps) {
    const controller = useWatched(p.controller);
    const config = useChatConfig();
    const terminals = controller.terminals;
    const terminalId = controller.trayTerminalId;
    return (
        <div className={cx('arc-bottom-tray', p.className)}>
            <div className="arc-bottom-tray-header">
                <span className="arc-bottom-tray-title">{t('Terminal')}</span>
                <button type="button" className="arc-icon-btn" aria-label={t('Hide terminal')}
                    title={t('Hide terminal')} onClick={() => controller.setBottomTrayOpen(false)}>
                    {config.icons.close}
                </button>
            </div>
            {terminals && (
                <TerminalView key={terminalId} backend={terminals} terminalId={terminalId}
                    cwd={controller.workingFolder} />
            )}
        </div>
    );
});
