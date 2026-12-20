import { e, m } from '@holders/core/react';
import { reactive, ThreadTranscript, type ThreadViewModel } from 'agentic-react-chat';
import type { KeyboardEvent } from 'react';

import { FakeCompany } from './FakeCompany.js';
import { ViewShell, type DemoViewProps } from './view-parts.js';

/** A company's homepage with a support chat at its right: one conversation (the selected one,
 *  shared with the other views) under a "Talk to us" banner, with a plain text box and Send. */
export const CustomerServiceView = reactive(function CustomerServiceView(p: DemoViewProps) {
    const thread = p.vm.active;
    return (
        <ViewShell className="demo-service">
            <FakeCompany />
            <aside className="demo-service-chat" aria-label="Customer service">
                <div className="demo-talk-banner">
                    <span className="demo-talk-avatar" aria-hidden="true">☺</span>
                    <span>
                        <strong>Talk to us</strong>
                        <small>Our genuine fake humans reply in seconds</small>
                    </span>
                </div>
                {thread && (
                    <ThreadTranscript
                        thread={thread}
                        emptyState={p.gate}
                        footer={<SimplePrompt thread={thread} placeholder="Ask about our fakes…" />}
                    />
                )}
            </aside>
        </ViewShell>
    );
});

/** A text box and a Send button: no model picker, pictures or other extras. */
const SimplePrompt = reactive(function SimplePrompt(p: { thread: ThreadViewModel; placeholder: string }) {
    const thread = p.thread;
    return (
        <div className="demo-simple-prompt">
            <e.TextBox
                label="Message"
                labelPlacement="none"
                placeholder={p.placeholder}
                value={{ get: () => thread.draftText, set: text => thread.setDraftText(text) }}
                htmlInput={{ onKeyDown: handleKeyDown }}
            />
            <m.Button className="demo-btn demo-btn-primary" primary disabled={!thread.draftText.trim()} onClick={send}>
                Send
            </m.Button>
        </div>
    );

    function send() {
        void thread.send(thread.draftText);
    }

    function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send();
        }
    }
});
