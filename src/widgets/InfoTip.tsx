import React, { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { cx } from '../styles.js';
import { t } from '../translation.js';
import { placePopover } from './place-popover.js';

/** Props for `InfoTip`. */
export interface InfoTipProps {
    /** The help shown in the bubble, which may hold buttons. */
    children: ReactNode;
    /** `'error'` shows an error icon, e.g. to explain what went wrong (default: `'info'`). */
    variant?: 'info' | 'error';
    className?: string;
}

/** How long the bubble stays after the pointer leaves, so it can move into the bubble. */
const HIDE_DELAY_MS = 150;

/** An ⓘ icon that shows help in a bubble while it (or the bubble) is hovered or focused, e.g.
 *  `<InfoTip>Shown in a bubble.</InfoTip>`. */
export function InfoTip(p: InfoTipProps) {
    const bubbleId = useId();
    const iconRef = useRef<HTMLSpanElement>(null);
    const active = useRef({ hovered: false, focused: false });
    const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const [anchor, setAnchor] = useState<DOMRect>();
    const isError = p.variant === 'error';
    useEffect(() => () => clearTimeout(hideTimer.current), []);
    return (
        <span className={cx('arc-infotip', isError && 'arc-infotip-error', p.className)}
            onMouseEnter={() => setActive('hovered', true)} onMouseLeave={() => setActive('hovered', false)}
            onFocus={() => setActive('focused', true)} onBlur={() => setActive('focused', false)}>
            <span ref={iconRef} className="arc-infotip-icon" role="img" tabIndex={0}
                aria-label={isError ? t('Error') : t('More information')} aria-describedby={anchor && bubbleId}
                onKeyDown={e => {
                    if (e.key === 'Escape') {
                        setAnchor(undefined);
                    }
                }}>
                {isError ? ERROR_ICON : INFO_ICON}
            </span>
            {anchor && (
                <span id={bubbleId} role="tooltip" className="arc-infotip-bubble"
                    ref={bubble => placePopover(bubble, anchor)}>
                    {p.children}
                </span>
            )}
        </span>
    );

    function setActive(kind: keyof typeof active.current, isActive: boolean) {
        active.current[kind] = isActive;
        clearTimeout(hideTimer.current);
        if (isActive) {
            setAnchor(previous => previous ?? iconRef.current?.getBoundingClientRect());
        } else if (!active.current.hovered && !active.current.focused) {
            hideTimer.current = setTimeout(() => setAnchor(undefined), HIDE_DELAY_MS);
        }
    }
}

/** The "Info" icon of Material Design. */
const INFO_ICON = (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="currentColor">
        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2m1 15h-2v-6h2zm0-8h-2V7h2z" />
    </svg>
);

/** The "Error" icon of Material Design. */
const ERROR_ICON = (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="currentColor">
        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2m1 15h-2v-2h2zm0-4h-2V7h2z" />
    </svg>
);
