// Default typefaces for embedded boards: Roboto Sans + Roboto Mono, plus
// Fuzzy Bubbles for the hand-drawn stack. Bundled @font-face rules (see
// quickdrawFonts.css) make these available in the browser; hosts doing
// headless/server rendering of snapshots should register the same families
// with their renderer (see the exported stacks below) so text measures and
// shapes identically on both sides.
import './quickdrawFonts.css';
import { setFontStacks } from '@quickdrawjs/core';

export const QUICKDRAW_FONT_STACKS = {
  draw: "'FuzzyBubbles', 'Fuzzy Bubbles', 'Quickdraw Hand', 'Libre Baskerville', Baskerville, Georgia, serif",
  sans: "'Roboto', system-ui, -apple-system, 'Segoe UI', sans-serif",
  mono: "'RobotoMono', 'Roboto Mono', ui-monospace, 'SF Mono', Menlo, monospace",
};

/** Apply a font-stack set to the underlying Quickdraw editor. */
export function applyQuickdrawFontStacks(stacks = QUICKDRAW_FONT_STACKS) {
  try {
    setFontStacks(stacks);
  } catch (err) {
    console.warn('[quickdraw] setFontStacks failed:', err?.message || err);
  }
}

applyQuickdrawFontStacks();
