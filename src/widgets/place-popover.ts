/** Places a `position: fixed` popover under `anchor`, or above it if it doesn't fit below, keeping
 *  it inside the window. Call it from the popover's `ref` callback. */
export function placePopover(popover: HTMLElement | null, anchor: DOMRect, margin = 8): void {
    if (popover) {
        const left = Math.min(anchor.left, window.innerWidth - popover.offsetWidth - margin);
        popover.style.left = `${Math.max(margin, left)}px`;
        const below = anchor.bottom + 4;
        const fitsBelow = below + popover.offsetHeight + margin <= window.innerHeight;
        popover.style.top = `${fitsBelow ? below : Math.max(margin, anchor.top - popover.offsetHeight - 4)}px`;
    }
}
