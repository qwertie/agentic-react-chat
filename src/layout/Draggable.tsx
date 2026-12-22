import { m, type FullDraggableProps } from '@loyc/hydra/react';
import type {} from '@loyc/hydra-html';
import React from 'react';

/** Props for `Draggable`: those of `m.Draggable`, plus `tabIndex`. */
export type DraggableProps = FullDraggableProps & {
    /** Makes it focusable on HTML heads without the arrow keys of `keyStep`, e.g. for a handle
     *  whose `onKeyDown` handles them. */
    tabIndex?: number;
};

/** A handle that the pointer drags to adjust an `xValue` and/or `yValue` `Holder`; Escape cancels
 *  a drag and restores the values. ARC's name for `m.Draggable` from `@loyc/hydra/react`. */
export function Draggable(p: DraggableProps) {
    return <m.Draggable {...getDraggableProps(p)} />;
}

/** Converts `DraggableProps` to the props of `m.Draggable`. */
export function getDraggableProps({ tabIndex, ...p }: DraggableProps): FullDraggableProps {
    return tabIndex === undefined ? p : { ...p, htmlDiv: { tabIndex, ...p.htmlDiv } };
}
