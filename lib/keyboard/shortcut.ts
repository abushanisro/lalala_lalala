// Whether a key press is a shortcut: a letter with Command (macOS) or Control held.
//
// A `keydown` that reaches the document is not always a key press. When the browser fills a field in by itself (a saved login,
// an address) it sends a `keydown` that names no key, so `key` is undefined although the listener's type says KeyboardEvent.
// A shortcut read from such an event is simply not that shortcut. Pure.

/** What of a key event a shortcut is read from; every part may be missing on an event the browser made up. */
export interface KeyPress {
  key?: string | undefined;
  metaKey?: boolean | undefined;
  ctrlKey?: boolean | undefined;
}

/** Command or Control with the letter, in either case ("k" matches "K" with Caps Lock on). */
export function isCommandShortcut(event: KeyPress, letter: string): boolean {
  if (typeof event.key !== "string") return false;
  return event.key.toLowerCase() === letter.toLowerCase() && (event.metaKey === true || event.ctrlKey === true);
}
