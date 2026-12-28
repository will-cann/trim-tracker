/**
 * Keyboard-wedge scanners (USB / Bluetooth HID) type the whole barcode in one
 * burst and usually finish with Enter or Tab.
 */
export const WEDGE_SUFFIX_KEYS = new Set(['Enter', 'Tab']);

export function isEditableTarget(el: EventTarget | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}
