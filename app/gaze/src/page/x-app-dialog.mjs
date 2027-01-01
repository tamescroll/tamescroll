// X on a phone, signed out, opens "Get the full app experience / Open X"
// over a profile. While it is open X cancels every touchmove and wheel on
// the document, so hiding it with CSS left a page that looked normal and
// could not be scrolled (reported 2027-01-01, measured on x.com/NASA).
// Only the dialog's own Dismiss button ends that, so this presses it.
//
// The dialog is see-through while that happens, so it does not flash. If
// X does not close it, it comes back into view for you to close yourself:
// an invisible dialog holding the page is the bug this file fixes.
//
// About a thousand pixels further down X opens a second one with NO
// Dismiss button (its link says ct=profile-modal-block). That is X's own
// limit for signed-out visitors, not a nag, so it is left alone, in view:
// signing in is the way past it.

// Matched from the link up, not with :has(): an old WebView throws on that.
export const APP_LINK = '[role="dialog"] a[href*="launch_app_store=true"]';
const DISMISS = 'button[aria-label="Dismiss"], button[data-dismiss-before-hydration]';
const RETRY_MS = 250;
const TRIES = 20;

/** Presses Dismiss until the dialog is gone; shows it again if it stays. */
export function dismiss(dialog, later = setTimeout) {
  if (dialog.dataset.tsAppDialog || !dialog.querySelector(DISMISS)) return;
  dialog.dataset.tsAppDialog = '1';
  dialog.style.setProperty('opacity', '0', 'important');
  let left = TRIES;
  const press = () => {
    if (!dialog.isConnected) return;
    const button = dialog.querySelector(DISMISS);
    // X marks a dialog it is already closing; pressing again is harmless
    // but pointless.
    if (button && dialog.dataset.state !== 'closed') button.click();
    left -= 1;
    if (left > 0) later(press, RETRY_MS);
    else dialog.style.removeProperty('opacity');
  };
  press();
}

function sweep() {
  for (const a of document.querySelectorAll(APP_LINK)) dismiss(a.closest('[role="dialog"]'));
}

/** Starts watching. Safe to call twice. */
export function start() {
  if (window.__tsXAppDialog) return;
  window.__tsXAppDialog = 1;
  sweep();
  new MutationObserver(sweep).observe(document.documentElement, { childList: true, subtree: true });
}
