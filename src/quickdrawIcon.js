import { defaultIcons } from '@domternal/core';

/**
 * Icon key for the Quickdraw slash-menu item, resolved against Domternal's
 * shared `defaultIcons` set (the same registry its built-in items use).
 */
export const QUICKDRAW_ICON_KEY = 'pencilRuler';

// Phosphor "pencil-ruler" (regular weight) as inline SVG, in the same
// format as Domternal's built-in icon entries. Domternal 0.14's shared set
// has no pencil-ruler glyph, so we register ours under QUICKDRAW_ICON_KEY.
const PENCIL_RULER_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor"><path d="M208,32H160a16,16,0,0,0-16,16V208a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V48A16,16,0,0,0,208,32Zm0,176H160V176h24a8,8,0,0,0,0-16H160V136h24a8,8,0,0,0,0-16H160V96h24a8,8,0,0,0,0-16H160V48h48V208ZM77.66,26.34a8,8,0,0,0-11.32,0l-32,32A8,8,0,0,0,32,64V208a16,16,0,0,0,16,16H96a16,16,0,0,0,16-16V64a8,8,0,0,0-2.34-5.66ZM48,176V80H64v96ZM80,80H96v96H80ZM72,43.31,92.69,64H51.31ZM48,208V192H96v16Z"/></svg>';

/**
 * Register the pencil-ruler glyph in Domternal's shared icon set (once,
 * idempotent — never overwrites an existing entry, e.g. if a future
 * Domternal release ships its own pencil-ruler). Runs automatically on
 * import; exported for hosts that prefer an explicit call.
 */
export function registerQuickdrawIcon() {
  try {
    if (defaultIcons && typeof defaultIcons === 'object' && !defaultIcons[QUICKDRAW_ICON_KEY]) {
      defaultIcons[QUICKDRAW_ICON_KEY] = PENCIL_RULER_SVG;
    }
  } catch {
    // Shared icon set unavailable/frozen — slash items simply render
    // without an icon rather than breaking the editor.
  }
}

registerQuickdrawIcon();
