import React from 'react';

import type { ChatController } from '../core/ChatController.js';
import { t } from '../i18n.js';
import { SubagentHeader } from '../output/SubagentHeader.js';
import { reactive, useWatched } from '../reactivity.js';
import { cx } from '../styles.js';
import { MessageList } from './MessageList.js';

/** Props for `SubagentTab`. */
export interface SubagentTabProps {
    controller: ChatController;
    /** `ThreadMeta.id` of a subagent's conversation, a subagent of the selected conversation. */
    threadId: string;
    className?: string;
}

/** A subagent's conversation, read-only and live, for a tab of the `RightPanel`. */
export const SubagentTab = reactive(function SubagentTab(p: SubagentTabProps) {
    const controller = useWatched(p.controller);
    const agent = controller.getSubagent(p.threadId)?.agent;
    return (
        <div className={cx('arc-subagent-tab', p.className)}>
            {agent && (
                <div className="arc-subagent-tab-header" title={t("Only the subagent's report reaches the agent")}>
                    <SubagentHeader agent={agent} controller={controller} />
                </div>
            )}
            <MessageList controller={controller} subagentThreadId={p.threadId} emptyState={t('No messages yet')} />
        </div>
    );
});
