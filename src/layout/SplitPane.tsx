import type { Holder } from '@holders/core';
import { c, type SplitPaneSide } from '@holders/core/react';
import type {} from '@holders/html';
import React from 'react';

import { cx, makePartProps, type PartStyle } from '../styles.js';
import { getDraggableProps, type DraggableProps } from './Draggable.js';

export interface SplitPaneProps extends PartStyle {
    /** Which child's size is controlled by `size` (`top`/`bottom` stacks vertically;
     *  `left`/`right` splits horizontally). Default: `'top'`. */
    primary?: 'top' | 'bottom' | 'left' | 'right';
    /** Controlled `Holder<number>` or initial numeric size in pixels. */
    size: Holder<number> | number;
    minSize?: number;
    maxSize?: number;
    clampSize?(proposedSize: number): number;
    /** Props forwarded to the `<Draggable>` divider. */
    separatorProps?: DraggableProps;
    /** Style overrides for the primary pane. */
    primaryPart?: PartStyle;
    /** When true, omits the outer flex container and returns a fragment. */
    noContainer?: boolean;
    children: [React.ReactNode, React.ReactNode];
}

/** Renders two panes separated by a draggable divider: `c.SplitPane` from `@holders/core/react`,
 *  with ARC's props and classes. */
export function SplitPane(p: SplitPaneProps) {
    const primary = p.primary ?? 'top';
    const isVertical = primary === 'top' || primary === 'bottom';
    const side: SplitPaneSide = {
        ...makePartProps(p.primaryPart, 'arc-split-primary'),
        size: p.size,
        minSize: p.minSize,
        clampSize: proposed => Math.min(p.maxSize ?? Infinity, p.clampSize ? p.clampSize(proposed) : proposed),
    };
    return (
        <c.SplitPane {...makePartProps(p, 'arc-split-pane')} {...{ [primary]: side }} noContainer={p.noContainer}
            inSeparator={getDraggableProps({
                ...p.separatorProps,
                className: cx('arc-split-bar', isVertical ? 'arc-split-bar-h' : 'arc-split-bar-v',
                    p.separatorProps?.className),
            })}>
            {p.children}
        </c.SplitPane>
    );
}
