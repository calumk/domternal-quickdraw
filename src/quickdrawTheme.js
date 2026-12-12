// Theme registry for embedded Quickdraw boards.
//
// Quickdraw itself supports 'light'/'dark' (editor.setTheme(), the board
// ⋮-menu switcher, canvas paper + shape colors all follow it), but the
// Domternal wrapper mounts one editor per board node, so the host needs a
// way to (a) pick the initial theme per editor config and (b) push app-level
// theme changes to boards that are already mounted. This module is that seam:
//
//   QuickdrawBoard.configure({ theme: 'dark' })        // initial theme
//   QuickdrawBoard.configure({ theme: 'auto' })        // follow the OS, live
//   setQuickdrawTheme('dark')                          // runtime, all boards
//   subscribeQuickdrawTheme((id, boardId) => { ... })  // mirror menu picks
//
// Precedence: a runtime setQuickdrawTheme('light'|'dark') wins over the
// configured option for every board (mounted and future). Passing 'auto'
// clears that override; boards then fall back to their configured option
// ('auto' = prefers-color-scheme). Theme is a view preference only — like
// Quickdraw's own editor state it is never written into the document HTML
// or the drawing snapshot.

const listeners = new Set();

// Mounted boards: boardId -> { option, auto, applyTheme } (see register below).
const boards = new Map();

let explicitTheme = null; // 'light' | 'dark' | null (set by setQuickdrawTheme)
let mediaQuery = null;

function safeResolveFunction(fn) {
  try {
    return fn();
  } catch (err) {
    console.warn('[quickdraw] theme resolver threw:', err?.message || err);
    return undefined;
  }
}

/**
 * Normalize a theme value (or resolver function) to
 * 'light' | 'dark' | 'auto' | null (unrecognized).
 */
export function normalizeQuickdrawTheme(value) {
  const v = typeof value === 'function' ? safeResolveFunction(value) : value;
  return v === 'light' || v === 'dark' || v === 'auto' ? v : null;
}

function systemTheme() {
  try {
    if (typeof matchMedia !== 'function') return 'light';
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function resolveOption(option) {
  const v = normalizeQuickdrawTheme(option);
  if (v === 'auto') return systemTheme();
  if (v === 'dark') return 'dark';
  return 'light';
}

/**
 * Effective initial theme for a board configured with `option`:
 * the runtime override (see setQuickdrawTheme) if one is in effect,
 * otherwise the option resolved ('auto'/invalid -> OS / 'light').
 * Returns 'light' | 'dark'.
 */
export function resolveQuickdrawTheme(option) {
  return explicitTheme ?? resolveOption(option);
}

function isAutoOption(option) {
  return normalizeQuickdrawTheme(option) === 'auto';
}

function applyToBoards(resolveForEntry) {
  for (const entry of [...boards.values()]) {
    let themeId;
    try {
      themeId = resolveForEntry(entry);
    } catch {
      continue;
    }
    if (themeId !== 'light' && themeId !== 'dark') continue;
    try {
      entry.applyTheme(themeId);
    } catch {
      // one broken board must not stop the rest
    }
  }
}

function onSystemThemeChange() {
  if (explicitTheme) return; // explicit host override wins over the OS
  applyToBoards((entry) => (entry.auto ? systemTheme() : null));
}

function hasAutoBoards() {
  for (const entry of boards.values()) {
    if (entry.auto) return true;
  }
  return false;
}

function ensureMediaListener() {
  if (mediaQuery || typeof matchMedia !== 'function') return;
  try {
    mediaQuery = matchMedia('(prefers-color-scheme: dark)');
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', onSystemThemeChange);
    } else if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(onSystemThemeChange); // legacy Safari
    }
  } catch {
    mediaQuery = null;
  }
}

function releaseMediaListenerIfIdle() {
  if (!mediaQuery || hasAutoBoards()) return;
  try {
    if (typeof mediaQuery.removeEventListener === 'function') {
      mediaQuery.removeEventListener('change', onSystemThemeChange);
    } else if (typeof mediaQuery.removeListener === 'function') {
      mediaQuery.removeListener(onSystemThemeChange);
    }
  } catch {
    // noop
  }
  mediaQuery = null;
}

/**
 * Register a mounted board for theme pushes. `entry` is
 * `{ option, applyTheme }` where applyTheme(themeId) switches the board's
 * editor. Returns the stored entry — keep it and pass it back to
 * unregisterQuickdrawBoardTheme on destroy.
 */
export function registerQuickdrawBoardTheme(boardId, entry) {
  if (!boardId || !entry || typeof entry.applyTheme !== 'function') return null;
  const stored = {
    option: entry.option,
    auto: isAutoOption(entry.option),
    applyTheme: entry.applyTheme,
  };
  boards.set(boardId, stored);
  if (stored.auto) ensureMediaListener();
  return stored;
}

export function unregisterQuickdrawBoardTheme(boardId, entry) {
  // Only remove our own entry (a duplicated boardId may have replaced it).
  if (!entry || boards.get(boardId) !== entry) return;
  boards.delete(boardId);
  releaseMediaListenerIfIdle();
}

/**
 * Switch every mounted board to 'light'/'dark' and make that the initial
 * theme for boards mounted afterwards. Pass 'auto' to clear the override:
 * boards then fall back to their configured option ('auto' follows the OS
 * prefers-color-scheme, live). Also accepts a resolver function returning
 * one of those values. Returns the normalized value applied (or the
 * current override when the input is unrecognized).
 */
export function setQuickdrawTheme(theme) {
  const v = normalizeQuickdrawTheme(theme);
  if (!v) {
    console.warn(
      `[quickdraw] setQuickdrawTheme: expected 'light', 'dark' or 'auto', got ${String(theme)}`,
    );
    return getQuickdrawTheme();
  }
  if (v === 'auto') {
    explicitTheme = null;
    applyToBoards((entry) => resolveOption(entry.option));
  } else {
    explicitTheme = v;
    applyToBoards(() => v);
  }
  return v;
}

/**
 * The runtime override set via setQuickdrawTheme, or 'auto' when none is in
 * effect (boards then use their configured theme option).
 */
export function getQuickdrawTheme() {
  return explicitTheme ?? 'auto';
}

/**
 * Subscribe to theme changes on mounted boards — fired for board-menu picks
 * and for setQuickdrawTheme pushes alike, as listener(themeId, boardId).
 * Returns an unsubscribe function.
 */
export function subscribeQuickdrawTheme(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Notify subscribers that a board's editor theme changed. */
export function notifyQuickdrawTheme(themeId, boardId) {
  if (themeId !== 'light' && themeId !== 'dark') return;
  for (const listener of [...listeners]) {
    try {
      listener(themeId, boardId);
    } catch {
      // one bad listener must not break theme sync for the others
    }
  }
}
