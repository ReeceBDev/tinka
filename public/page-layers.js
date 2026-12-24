// What the browser itself closes with Escape in a page: a modal <dialog>, or an open popover.
// The page hears nothing it could answer, so Tinka looks before it takes Escape as leaving.

// Also inside web components: a selector stops at a shadow root. (A closed one cannot be seen.)
function all(root, selector) {
  const found = [];
  for (const element of root.querySelectorAll('*')) {
    if (element.matches(selector)) found.push(element);
    if (element.shadowRoot) found.push(...all(element.shadowRoot, selector));
  }
  return found;
}
/** The topmost one in this document, or null. Opening a modal dialog closes popovers outside it, so
 *  an open popover is always above. */
export function nativeLayer(doc) {
  try {
    const last = selector => all(doc, selector).filter(element => element.popover !== 'manual' && element.getAttribute('closedby') !== 'none').at(-1);
    return last(':popover-open') || last('dialog:modal') || null;
  } catch { return null; }
}
/** Close it as Escape would: a dialog may refuse in its `cancel` event. */
export function closeLayer(layer) {
  if (layer.matches(':popover-open')) { layer.hidePopover(); return; }
  if (layer.requestClose) { layer.requestClose(); return; }
  const view = layer.ownerDocument.defaultView;
  if (layer.dispatchEvent(new view.Event('cancel', {cancelable:true}))) layer.close();
}
