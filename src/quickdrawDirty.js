// Dirty-board tracking for embedded Quickdraw boards.
//
// Board snapshots autosave straight to their own storage endpoint, bypassing
// the host document/form draft — the document HTML only carries the boardId,
// so without this the host form (and its Save button) never notices drawing
// edits.
//
// Note: boards stay dirty until the host acknowledges them with an explicit
// save, even though snapshots are already persisted underneath. That is
// deliberate: it keeps Save enabled after drawing (autosave would otherwise
// clean the flag ~400ms later, before anyone can click it) and lets
// save/export/leave guards flush first via flushQuickdrawBoards().
//
// This module is framework-agnostic: `dirtyBoards` is a plain Set plus a
// subscribe() hook, so Vue/React/vanilla hosts can bridge it into their own
// reactivity (see README for a Vue example).

const listeners = new Set();

// Immediate-save callbacks registered by mounted NodeViews (boardId → flush).
// Lets Save / export / navigation flush the debounced autosave first.
const flushers = new Map();

/** BoardIds with user edits not yet acknowledged by an explicit host save. */
export const dirtyBoards = new Set();

function notifyDirtyBoards() {
  for (const listener of [...listeners]) {
    try {
      listener(dirtyBoards);
    } catch {
      // one bad listener must not break dirty tracking for the others
    }
  }
}

/**
 * Subscribe to dirty-set changes. The listener runs synchronously after
 * every markBoardDirty/markBoardClean that actually changes the set.
 * Returns an unsubscribe function.
 */
export function subscribeDirtyBoards(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function markBoardDirty(boardId) {
  if (!boardId || dirtyBoards.has(boardId)) return;
  dirtyBoards.add(boardId);
  notifyDirtyBoards();
}

export function markBoardClean(boardId) {
  if (!boardId || !dirtyBoards.delete(boardId)) return;
  notifyDirtyBoards();
}

export function registerBoardFlush(boardId, fn) {
  if (boardId && typeof fn === 'function') flushers.set(boardId, fn);
}

export function unregisterBoardFlush(boardId) {
  flushers.delete(boardId);
}

export function hasBoardFlush(boardId) {
  return flushers.has(boardId);
}

/**
 * Run every registered immediate-save. Resolves with the boardIds whose
 * snapshots were successfully persisted.
 */
export async function flushQuickdrawBoards() {
  const ok = [];
  for (const [id, fn] of [...flushers.entries()]) {
    try {
      if (await fn()) ok.push(id);
    } catch {
      // keep dirty — host Save stays enabled so the user can retry
    }
  }
  return ok;
}
