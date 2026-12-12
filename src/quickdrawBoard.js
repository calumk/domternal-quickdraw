import { Node } from '@domternal/core';
import { createQuickdraw } from '@quickdrawjs/core';
import '@quickdrawjs/core/quickdraw.css';
import './quickdrawBoard.css';
import {
  markBoardClean,
  markBoardDirty,
  registerBoardFlush,
  unregisterBoardFlush,
} from './quickdrawDirty.js';
import './quickdrawFonts.js';
import { QUICKDRAW_ICON_KEY } from './quickdrawIcon.js';
import {
  notifyQuickdrawTheme,
  registerQuickdrawBoardTheme,
  resolveQuickdrawTheme,
  unregisterQuickdrawBoardTheme,
} from './quickdrawTheme.js';

const BOARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAVE_DELAY_MS = 400;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const DEFAULT_API_BASE_URL = '/api/quickdraw';

function newBoardId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `bd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Default snapshot persistence over REST:
 *   GET    {apiBaseUrl}/{boardId}        -> { snapshot } | 404
 *   PUT    {apiBaseUrl}/{boardId}        <- { snapshot }
 *   DELETE {apiBaseUrl}/{boardId}
 *
 * @param {string} apiBaseUrl Base URL for board endpoints (no trailing slash needed).
 * @returns {{ loadBoard: Function, saveBoard: Function, deleteBoard: Function }}
 *   loadBoard(boardId)    -> Promise<snapshot|null> (null when the board does not exist yet)
 *   saveBoard(boardId, snapshot) -> Promise<boolean> (false = host rejected the snapshot)
 *   deleteBoard(boardId)  -> Promise<void>
 */
export function createRestBoardStorage(apiBaseUrl = DEFAULT_API_BASE_URL) {
  const base = String(apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
  const urlFor = (boardId) => `${base}/${encodeURIComponent(boardId)}`;
  return {
    async loadBoard(boardId) {
      const res = await fetch(urlFor(boardId));
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Quickdraw load failed (HTTP ${res.status})`);
      const data = await res.json();
      return data?.snapshot ?? null;
    },
    async saveBoard(boardId, snapshot) {
      const res = await fetch(urlFor(boardId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshot }),
      });
      return res.ok;
    },
    async deleteBoard(boardId) {
      await fetch(urlFor(boardId), { method: 'DELETE' });
    },
  };
}

/**
 * Resolve the effective storage adapter from extension options. A custom
 * `storage` adapter may implement any subset of load/save/delete; missing
 * methods fall back to the REST adapter at `apiBaseUrl`. Custom saveBoard
 * may resolve false (or throw) to signal rejection; any other resolution
 * (including undefined) counts as saved.
 */
function resolveBoardStorage(options = {}) {
  const rest = createRestBoardStorage(options.apiBaseUrl || DEFAULT_API_BASE_URL);
  const custom = options.storage && typeof options.storage === 'object' ? options.storage : null;
  if (!custom) return rest;
  return {
    loadBoard: typeof custom.loadBoard === 'function' ? (id) => custom.loadBoard(id) : rest.loadBoard,
    saveBoard: typeof custom.saveBoard === 'function' ? (id, snap) => custom.saveBoard(id, snap) : rest.saveBoard,
    deleteBoard: typeof custom.deleteBoard === 'function' ? (id) => custom.deleteBoard(id) : rest.deleteBoard,
  };
}

function positiveNumberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

class QuickdrawNodeView {
  constructor(node, view, getPos, options = {}) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.boardId = node.attrs.boardId;
    this.storage = resolveBoardStorage(options);
    this.saveDelayMs = positiveNumberOr(options.saveDelayMs, SAVE_DELAY_MS);
    this.maxSnapshotBytes = positiveNumberOr(options.maxSnapshotBytes, MAX_SNAPSHOT_BYTES);
    // 'light' | 'dark' | 'auto' | (() => theme) — see quickdrawTheme.js.
    this.themeOption = options.theme;
    this.themeToggle = options.themeToggle !== false;
    this.watermark = options.watermark !== false;
    this.themeEntry = null;
    this.saveTimer = null;
    this.stopListening = null;
    this.board = null;
    this.destroyed = false;

    this.dom = document.createElement('div');
    this.dom.className = 'quickdraw-board-wrap';
    this.dom.setAttribute('data-quickdraw-board', '');
    if (this.boardId) this.dom.setAttribute('data-board-id', this.boardId);
    this.dom.contentEditable = 'false';
    // Never let the browser start a native drag from inside the board:
    // every drawing stroke is mousedown+move, which would otherwise drag
    // the whole node (the spec sets draggable:false, this is belt & braces
    // for sticky-note text drags etc.).
    this.dom.draggable = false;
    // Wrapper chrome (header bar/border) follows the board's theme via
    // data-qd-theme; kept in sync with the editor in mount().
    this.dom.dataset.qdTheme = resolveQuickdrawTheme(this.themeOption);
    this.dom.addEventListener('dragstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    const bar = document.createElement('div');
    bar.className = 'quickdraw-board-bar';
    bar.contentEditable = 'false';

    const label = document.createElement('span');
    label.className = 'quickdraw-board-label';
    label.textContent = 'Drawing';
    bar.appendChild(label);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'quickdraw-board-delete';
    del.textContent = 'Delete drawing';
    del.addEventListener('mousedown', (e) => e.preventDefault());
    del.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.deleteNode();
      if (this.boardId) {
        Promise.resolve()
          .then(() => this.storage.deleteBoard(this.boardId))
          .catch(() => {});
      }
    });
    bar.appendChild(del);
    this.dom.appendChild(bar);

    this.host = document.createElement('div');
    this.host.className = 'quickdraw-host';
    this.dom.appendChild(this.host);

    this.mount();
  }

  get editable() {
    try {
      return this.view.editable !== false && this.view.isEditable !== false;
    } catch {
      return true;
    }
  }

  async mount() {
    if (!this.boardId || !BOARD_ID_RE.test(this.boardId)) {
      this.host.textContent = 'Invalid drawing reference.';
      return;
    }
    const editable = this.editable;
    try {
      this.board = createQuickdraw({ container: this.host, theme: resolveQuickdrawTheme(this.themeOption), themeToggle: this.themeToggle, watermark: this.watermark, grid: 'none', readonly: !editable, hideUi: !editable, disablePanScroll: true });
      // House defaults: white paper, hand (pan) tool active so a fresh board
      // never catches the first click as a stray stroke. The light theme
      // ships warm paper (#fbf9f4); override it per instance (render reads
      // editor.theme live each frame). Re-applied after board-menu theme
      // switches so light is always white here; dark keeps its own paper.
      const whiten = () => {
        const ed = this.board?.editor;
        if (ed && ed.theme?.id === 'light' && ed.theme.background !== '#ffffff') {
          ed.theme = { ...ed.theme, background: '#ffffff' };
          try { ed.requestRender(); } catch { /* noop */ }
        }
      };
      // Mirror the editor's live theme onto the wrapper (the CSS chrome
      // follows data-qd-theme) — covers the initial theme, board-menu picks
      // and host-driven setQuickdrawTheme() pushes, all of which fire
      // the editor's 'theme' event. Subscribers are notified from there too,
      // so hosts can mirror board-menu picks into their own app state.
      const syncThemeChrome = () => {
        const id = this.board?.editor?.theme?.id;
        if (id === 'light' || id === 'dark') this.dom.dataset.qdTheme = id;
        whiten();
      };
      syncThemeChrome();
      try {
        this.board.editor.on?.('theme', () => {
          syncThemeChrome();
          notifyQuickdrawTheme(this.board?.editor?.theme?.id, this.boardId);
        });
      } catch { /* noop */ }
      // Lets hosts push app-level theme changes to this mounted board
      // (setQuickdrawTheme in quickdrawTheme.js).
      this.themeEntry = registerQuickdrawBoardTheme(this.boardId, {
        option: this.themeOption,
        applyTheme: (id) => this.applyQuickdrawTheme(id),
      });
      try { this.board.editor.setTool?.('hand'); } catch { /* noop */ }
      try { this.board.editor.setStyle?.('color', 'light-blue'); } catch { /* noop */ }
    } catch (err) {
      console.error('[quickdraw] mount failed:', err);
      this.host.textContent = 'Drawing failed to load.';
      return;
    }
    const { store } = this.board.editor;
    this.store = store;
    if (typeof store?.listen === 'function') {
      this.stopListening = store.listen((diff, source) => {
        if (source !== 'user' || this.destroyed) return;
        // Flag the host form dirty immediately — document HTML only carries
        // the boardId, so drawing strokes would otherwise go unnoticed until
        // some other edit happens.
        markBoardDirty(this.boardId);
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => this.save(store), this.saveDelayMs);
      });
    }
    // Lets host Save / export flush the debounced autosave before proceeding.
    registerBoardFlush(this.boardId, () => this.flush());
    try {
      const snapshot = await this.storage.loadBoard(this.boardId);
      if (this.destroyed) return;
      if (snapshot && typeof store?.loadSnapshot === 'function') {
        store.loadSnapshot(snapshot, 'remote');
        try { this.board.editor.fitContent({ animate: 0 }); } catch { /* noop */ }
      }
    } catch (err) {
      console.warn('[quickdraw] load error:', err?.message || err);
    }
    // If this boardId was duplicated (paste/duplicate), fork a new row so the
    // two views stop sharing one snapshot.
    try { this.forkIfDuplicated(); } catch { /* noop */ }
  }

  /** Push a host theme change ('light' | 'dark') into the mounted editor. */
  applyQuickdrawTheme(themeId) {
    try { this.board?.editor?.setTheme?.(themeId); } catch { /* noop */ }
  }

  async flush() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (this.destroyed || !this.store) return false;
    return this.save(this.store);
  }

  /** Persist the snapshot. Resolves true when storage accepted it. */
  async save(store) {
    if (this.destroyed || !this.boardId) return false;
    let snapshot;
    try {
      snapshot = store.getSnapshot();
    } catch {
      return false;
    }
    let json;
    try {
      json = JSON.stringify(snapshot);
    } catch {
      return false;
    }
    if (json.length > this.maxSnapshotBytes) {
      console.warn('[quickdraw] snapshot too large, skipping autosave');
      return false;
    }
    try {
      const result = await this.storage.saveBoard(this.boardId, snapshot);
      // NOTE: a successful autosave deliberately does NOT clear the dirty
      // flag — only an explicit host save does (see quickdrawDirty.js).
      // Adapters signal rejection with an explicit false; anything else
      // (true/undefined) counts as accepted.
      if (result === false) console.warn('[quickdraw] autosave rejected by storage');
      return result !== false;
    } catch (err) {
      console.warn('[quickdraw] autosave failed:', err?.message || err);
      return false;
    }
  }

  async forkIfDuplicated() {
    if (typeof this.getPos !== 'function' || !this.boardId) return;
    const { state } = this.view;
    let count = 0;
    state.doc.descendants((n) => {
      if (n.type.name === 'quickdrawBoard' && n.attrs.boardId === this.boardId) count += 1;
      return true;
    });
    if (count < 2) return;
    const nextId = newBoardId();
    try {
      const snapshot = await this.storage.loadBoard(this.boardId);
      if (snapshot) {
        await this.storage.saveBoard(nextId, snapshot);
      }
    } catch { /* keep editing the shared row rather than losing data */ return; }
    const pos = this.getPos();
    if (typeof pos !== 'number') return;
    try {
      const tr = this.view.state.tr.setNodeAttribute(pos, 'boardId', nextId);
      this.view.dispatch(tr);
    } catch { /* noop */ }
  }

  deleteNode() {
    if (typeof this.getPos !== 'function') return;
    const pos = this.getPos();
    if (typeof pos !== 'number') return;
    try {
      const tr = this.view.state.tr.delete(pos, pos + this.node.nodeSize);
      this.view.dispatch(tr);
      this.view.focus();
    } catch { /* noop */ }
  }

  update(node) {
    if (node.type.name !== 'quickdrawBoard') return false;
    if (node.attrs.boardId !== this.boardId) return false;
    this.node = node;
    return true;
  }

  selectNode() {
    this.dom.classList.add('is-selected');
  }

  deselectNode() {
    this.dom.classList.remove('is-selected');
  }

  stopEvent(event) {
    // Keep canvas/toolbar interaction inside the NodeView; let ProseMirror
    // handle nothing in here except the delete button (already stopped).
    if (event.target && this.dom.contains(event.target)) return true;
    return false;
  }

  ignoreMutation() {
    return true;
  }

  destroy() {
    // Best-effort final persist for strokes made <saveDelayMs before an
    // unmount (e.g. deleting the block) — fired before the destroyed flag
    // goes up so save() doesn't bail. The dirty flag is cleared either way
    // so a removed board can't keep host Save stuck on.
    const hadPending = !!this.saveTimer;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (hadPending && this.store) {
      try { this.save(this.store); } catch { /* noop */ }
    }
    this.destroyed = true;
    unregisterQuickdrawBoardTheme(this.boardId, this.themeEntry);
    this.themeEntry = null;
    unregisterBoardFlush(this.boardId);
    markBoardClean(this.boardId);
    try { this.stopListening?.(); } catch { /* noop */ }
    try { this.board?.destroy(); } catch { /* noop */ }
    this.board = null;
  }
}

/**
 * Domternal node embedding an editable Quickdraw whiteboard.
 *
 * The document only stores `<div data-quickdraw-board data-board-id="…">`;
 * the drawing snapshot itself lives in host-provided storage (see options).
 *
 * Options (via QuickdrawBoard.configure({...})):
 * - apiBaseUrl {string} REST base for the default storage adapter
 *   (default '/api/quickdraw'). Ignored for methods a custom storage implements.
 * - storage {{loadBoard, saveBoard, deleteBoard}} custom persistence adapter;
 *   any subset may be implemented, the rest fall back to REST at apiBaseUrl.
 *   loadBoard(boardId) -> snapshot|null; saveBoard(boardId, snapshot) ->
 *   false/throw to signal rejection, anything else = accepted;
 *   deleteBoard(boardId) -> void.
 * - saveDelayMs {number} autosave debounce (default 400).
 * - maxSnapshotBytes {number} skip autosaves larger than this (default 8 MiB).
 * - theme {'light'|'dark'|'auto'|Function} initial board theme (default
 *   'light'). 'auto' follows the OS prefers-color-scheme live; a function is
 *   called at mount and should return 'light' | 'dark' | 'auto'. Hosts can
 *   also push changes at runtime with setQuickdrawTheme() (quickdrawTheme.js),
 *   which overrides this option until passed 'auto' again.
 * - themeToggle {boolean} show Quickdraw's in-board ⋮-menu theme switcher
 *   (default true). Set false when the host owns theme chrome.
 * - watermark {boolean} show the small "Quickdraw" mark in the board's
 *   corner (default true, matching upstream). Set false to remove it —
 *   no purchase required upstream.
 */
export const QuickdrawBoard = Node.create({
  name: 'quickdrawBoard',
  group: 'block',
  atom: true,
  // NOTE: intentionally NOT draggable. The node spec's draggable flag makes
  // the browser natively drag the whole wrapper on mousedown+move — i.e.
  // every drawing stroke became a Domternal node drag. Blocks are still
  // movable via the block drag handle / cut+paste.
  draggable: false,
  selectable: true,
  isolating: true,

  addOptions() {
    return {
      apiBaseUrl: DEFAULT_API_BASE_URL,
      storage: null,
      saveDelayMs: SAVE_DELAY_MS,
      maxSnapshotBytes: MAX_SNAPSHOT_BYTES,
      theme: 'light',
      themeToggle: true,
      watermark: true,
    };
  },

  addAttributes() {
    return {
      boardId: { default: null },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-quickdraw-board]',
        getAttrs: (el) => ({ boardId: el.getAttribute('data-board-id') }),
      },
    ];
  },

  renderHTML({ node }) {
    return [
      'div',
      { 'data-quickdraw-board': '', 'data-board-id': node.attrs.boardId || '' },
    ];
  },

  addCommands() {
    return {
      insertQuickdrawBoard:
        () =>
        ({ commands }) => {
          const boardId = newBoardId();
          return commands.insertContent({
            type: 'quickdrawBoard',
            attrs: { boardId },
          });
        },
    };
  },

  addNodeView() {
    const options = this.options;
    return (node, view, getPos) => new QuickdrawNodeView(node, view, getPos, options);
  },
});

/**
 * Ready-made slash-menu item for inserting a board, for hosts using
 * SlashCommand from @domternal/extension-block-controls:
 *   items: (defaults) => [...defaults, QUICKDRAW_SLASH_ITEM]
 * Importing this package registers the pencil-ruler glyph it references
 * (see quickdrawIcon.js), so the icon renders without host-side setup.
 */
export const QUICKDRAW_SLASH_ITEM = {
  name: 'quickdrawBoard',
  label: 'Quickdraw',
  description: 'Insert an editable whiteboard',
  keywords: ['drawing', 'whiteboard', 'sketch', 'quickdraw'],
  icon: QUICKDRAW_ICON_KEY,
  command: 'insertQuickdrawBoard',
};
