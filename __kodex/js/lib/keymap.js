// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : keymap.js
// Description : Provides global and editor keybinding registration utilities.
// -----------------------------------------------------------------------------

const KEYMAP_GROUPS = Object.freeze({
  GLOBAL_PLUS_EDITOR: "global-plus-editor",
  EDITOR_ONLY: "editor-only"
});

let configuredEditorShellHandlers = null;
const registeredEditorGroups = new WeakMap();

const WINDOW_SHORTCUTS = Object.freeze([
  { id: "save-active-tab", action: "saveActiveTab", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: true, alt: false, shift: false, key: "s" },
  { id: "xref-workspace", action: "openXrefWorkspace", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "x" },
  { id: "xref-file", action: "openXrefFile", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: true, key: "x" },
  { id: "grep-workspace", action: "openGrepWorkspace", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "g" },
  { id: "grep-file", action: "openGrepFile", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: true, key: "g" },
  { id: "reopen-last-closed-tab", action: "reopenLastClosedTab", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "o" },
  { id: "switch-next-tab", action: "switchToNextTab", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "`" },
  { id: "close-active-tab", action: "closeActiveTab", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "w" },
  { id: "toggle-workspace-panel", action: "toggleWorkspacePanel", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "p" },
  { id: "show-file-tags", action: "activateWorkspaceTagsTab", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "t" },
  { id: "toggle-preview", action: "togglePreview", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "v" },
  { id: "toggle-minimap", action: "toggleMinimap", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "m" },
  { id: "toggle-word-wrap", action: "toggleWordWrap", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "c" },
  { id: "open-in-new-tab", action: "openInNewTab", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "n" },
  { id: "navigate-back-left", action: "goBack", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "ArrowLeft" },
  { id: "navigate-back-down", action: "goBack", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "ArrowDown" },
  { id: "navigate-forward-right", action: "goForward", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "ArrowRight" },
  { id: "navigate-forward-up", action: "goForward", group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR, ctrl: false, alt: true, shift: false, key: "ArrowUp" },
  {
    id: "switch-tab-index",
    action: "switchToTabByIndex",
    group: KEYMAP_GROUPS.GLOBAL_PLUS_EDITOR,
    ctrl: false,
    alt: true,
    shift: false,
    keyPattern: /^[1-9]$/,
    argsFromEvent: (event) => [parseInt(event.key, 10) - 1]
  }
]);

const EDITOR_ONLY_ACTIONS = Object.freeze([
  {
    id: "ctx-goto-definition",
    label: "Go to Definition",
    action: "gotoDefinitionAtCursor",
    keybindings: [
      { keyCode: "F12" },
      { alt: true, keyCode: "KeyD" }
    ],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 1.5,
    precondition: "kodex.hasSymbol"
  },
  {
    id: "ctx-goto-declaration",
    label: "Go to Declaration",
    action: "gotoDeclarationAtCursor",
    keybindings: [
      { alt: true, shift: true, keyCode: "KeyD" }
    ],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 1.6,
    precondition: "kodex.hasSymbol"
  },
  {
    id: "ctx-goto-references",
    label: "Go to References",
    action: "findReferencesInFileAtCursor",
    keybindings: [
      { shift: true, keyCode: "F12" },
      { alt: true, keyCode: "KeyR" }
    ],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 1.7,
    precondition: "kodex.hasSymbol"
  },
  {
    id: "ctx-find-all-references",
    label: "Find All References",
    action: "findAllReferencesAtCursor",
    keybindings: [
      { alt: true, shift: true, keyCode: "KeyR" }
    ],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 1.8,
    precondition: "kodex.hasSymbol"
  },
  {
    id: "ctx-show-callers",
    label: "Show Call Hierarchy: Callers",
    action: "showCallersAtCursor",
    keybindings: [
      { alt: true, keyCode: "KeyH" }
    ],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 1.9,
    precondition: "kodex.hasSymbol"
  },
  {
    id: "ctx-show-callees",
    label: "Show Call Hierarchy: Callees",
    action: "showCalleesAtCursor",
    keybindings: [
      { alt: true, shift: true, keyCode: "KeyH" }
    ],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 2.0,
    precondition: "kodex.hasSymbol"
  },
  {
    id: "ctx-show-supertypes",
    label: "Show Type Hierarchy: Supertypes",
    action: "showSupertypesAtCursor",
    keybindings: [
      { alt: true, keyCode: "KeyY" }
    ],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 2.1,
    precondition: "kodex.hasSymbol"
  },
  {
    id: "ctx-show-subtypes",
    label: "Show Type Hierarchy: Subtypes",
    action: "showSubtypesAtCursor",
    keybindings: [
      { alt: true, shift: true, keyCode: "KeyY" }
    ],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 2.2,
    precondition: "kodex.hasSymbol"
  },
  {
    id: "ctx-show-implementations",
    label: "Find Implementations",
    action: "showImplementationsAtCursor",
    keybindings: [
      { ctrl: true, keyCode: "F12" }
    ],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 2.3,
    precondition: "kodex.hasSymbol"
  }
]);

const EDITOR_SHELL_ACTIONS = Object.freeze([
  {
    id: "kodex-save-active-tab",
    label: "Download File",
    action: "saveActiveTab",
    keybindings: [
      { ctrl: true, keyCode: "KeyS" }
    ]
  },
  {
    id: "kodex-xref-workspace",
    label: "Workspace Symbols",
    action: "openXrefWorkspace",
    keybindings: [
      { alt: true, keyCode: "KeyX" }
    ]
  },
  {
    id: "kodex-xref-file",
    label: "File Symbols",
    action: "openXrefFile",
    keybindings: [
      { alt: true, shift: true, keyCode: "KeyX" }
    ]
  },
  {
    id: "kodex-grep-workspace",
    label: "Grep Search (Workspace)",
    action: "openGrepWorkspace",
    keybindings: [
      { alt: true, keyCode: "KeyG" }
    ]
  },
  {
    id: "kodex-grep-file",
    label: "Grep Search (File)",
    action: "openGrepFile",
    keybindings: [
      { alt: true, shift: true, keyCode: "KeyG" }
    ]
  },
  {
    id: "kodex-reopen-last-closed-tab",
    label: "Reopen Last Closed Tab",
    action: "reopenLastClosedTab",
    keybindings: [
      { alt: true, keyCode: "KeyO" }
    ]
  },
  {
    id: "kodex-switch-tab",
    label: "Switch Tab",
    action: "switchToNextTab",
    keybindings: [
      { alt: true, keyCode: "Backquote" }
    ]
  },
  {
    id: "kodex-close-tab",
    label: "Close Tab",
    action: "closeActiveTab",
    keybindings: [
      { alt: true, keyCode: "KeyW" }
    ]
  },
  {
    id: "kodex-toggle-workspace-panel",
    label: "Toggle Workspace Panel",
    action: "toggleWorkspacePanel",
    keybindings: [
      { alt: true, keyCode: "KeyP" }
    ]
  },
  {
    id: "kodex-show-file-tags",
    label: "Switch to File Tags",
    action: "activateWorkspaceTagsTab",
    keybindings: [
      { alt: true, keyCode: "KeyT" }
    ]
  },
  {
    id: "kodex-toggle-preview",
    label: "Toggle Preview",
    action: "togglePreview",
    keybindings: [
      { alt: true, keyCode: "KeyV" }
    ]
  },
  {
    id: "kodex-toggle-minimap",
    label: "Toggle Minimap",
    action: "toggleMinimap",
    keybindings: [
      { alt: true, keyCode: "KeyM" }
    ]
  },
  {
    id: "kodex-toggle-word-wrap",
    label: "Toggle Word Wrap",
    action: "toggleWordWrap",
    keybindings: [
      { alt: true, keyCode: "KeyC" }
    ]
  },
  {
    id: "kodex-open-in-new-tab",
    label: "Open in New Tab",
    action: "openInNewTab",
    keybindings: [
      { alt: true, keyCode: "KeyN" }
    ]
  },
  {
    id: "kodex-go-back",
    label: "Navigate Back",
    action: "goBack",
    keybindings: [
      { alt: true, keyCode: "LeftArrow" },
      { alt: true, keyCode: "DownArrow" }
    ]
  },
  {
    id: "kodex-go-forward",
    label: "Navigate Forward",
    action: "goForward",
    keybindings: [
      { alt: true, keyCode: "RightArrow" },
      { alt: true, keyCode: "UpArrow" }
    ]
  }
]);

function buildIndexedEditorShellActions() {
  return Array.from({ length: 9 }, (_, index) => ({
    id: `kodex-switch-tab-${index + 1}`,
    label: `Switch to Tab ${index + 1}`,
    action: "switchToTabByIndex",
    args: [index],
    keybindings: [
      { alt: true, keyCode: `Digit${index + 1}` }
    ]
  }));
}

function getRegisteredGroups(editor) {
  let groups = registeredEditorGroups.get(editor);
  if (!groups) {
    groups = new Set();
    registeredEditorGroups.set(editor, groups);
  }
  return groups;
}

function isEditorGroupRegistered(editor, group) {
  return getRegisteredGroups(editor).has(group);
}

function markEditorGroupRegistered(editor, group) {
  getRegisteredGroups(editor).add(group);
}

function matchesWindowShortcut(event, shortcut) {
  const ctrl = !!(event.ctrlKey || event.metaKey);
  const alt = !!event.altKey;
  const shift = !!event.shiftKey;

  if (ctrl !== !!shortcut.ctrl) return false;
  if (alt !== !!shortcut.alt) return false;
  if (shift !== !!shortcut.shift) return false;

  if (shortcut.keyPattern) {
    return shortcut.keyPattern.test(event.key);
  }

  return String(event.key || "").toLowerCase() === String(shortcut.key || "").toLowerCase();
}

function invokeWindowHandler(shortcut, handlers, event) {
  const handler = handlers?.[shortcut.action];
  if (typeof handler !== "function") return false;
  const args = shortcut.argsFromEvent ? shortcut.argsFromEvent(event) : [];
  handler(...args);
  return true;
}

function toMonacoKeybinding(monaco, keybinding) {
  let binding = 0;
  if (keybinding.ctrl) binding |= monaco.KeyMod.CtrlCmd;
  if (keybinding.alt) binding |= monaco.KeyMod.Alt;
  if (keybinding.shift) binding |= monaco.KeyMod.Shift;

  const keyCode = monaco.KeyCode[keybinding.keyCode];
  if (typeof keyCode !== "number") {
    throw new Error(`Unsupported Monaco key code: ${keybinding.keyCode}`);
  }

  return binding | keyCode;
}

function registerEditorActions(editor, monaco, actions, handlers, group) {
  if (!editor || !monaco || !handlers) return;
  if (isEditorGroupRegistered(editor, group)) return;

  for (const action of actions) {
    const handler = handlers[action.action];
    if (typeof handler !== "function") continue;

    editor.addAction({
      id: action.id,
      label: action.label,
      keybindings: action.keybindings.map((binding) => toMonacoKeybinding(monaco, binding)),
      contextMenuGroupId: action.contextMenuGroupId,
      contextMenuOrder: action.contextMenuOrder,
      precondition: action.precondition,
      run: () => handler(...(action.args || []))
    });
  }

  markEditorGroupRegistered(editor, group);
}

export function setEditorShellKeymapHandlers(handlers) {
  configuredEditorShellHandlers = handlers || null;
}

export function registerWindowKeymaps({ target = window, handlers }) {
  if (!target || !handlers) return () => { };

  const dispatchShortcut = (eventLike) => {
    for (const shortcut of WINDOW_SHORTCUTS) {
      if (!matchesWindowShortcut(eventLike, shortcut)) continue;
      if (!invokeWindowHandler(shortcut, handlers, eventLike)) continue;
      return true;
    }
    return false;
  };

  const listener = (event) => {
    if (event.defaultPrevented) return;
    if (dispatchShortcut(event)) {
      event.preventDefault();
    }
  };

  const messageListener = (event) => {
    const data = event?.data;
    if (!data || typeof data !== "object") return;
    if (data.type !== "kodex-keydown") return;

    const synthetic = {
      key: String(data.key || ""),
      ctrlKey: !!(data.ctrlKey || data.metaKey),
      altKey: !!data.altKey,
      shiftKey: !!data.shiftKey,
      metaKey: !!data.metaKey,
      defaultPrevented: false
    };

    if (dispatchShortcut(synthetic)) {
      try {
        event.source?.postMessage({ type: "kodex-keydown-handled", key: synthetic.key }, "*");
      } catch { }
    }
  };

  target.addEventListener("keydown", listener);
  target.addEventListener("message", messageListener);
  return () => {
    target.removeEventListener("keydown", listener);
    target.removeEventListener("message", messageListener);
  };
}

export function registerEditorSemanticKeymaps({ editor, monaco, handlers }) {
  registerEditorActions(editor, monaco, EDITOR_ONLY_ACTIONS, handlers, "editor-only");
}

export function registerEditorShellKeymaps({ editor, monaco, handlers = configuredEditorShellHandlers } = {}) {
  if (!handlers) return;
  registerEditorActions(editor, monaco, [...EDITOR_SHELL_ACTIONS, ...buildIndexedEditorShellActions()], handlers, "global-plus-editor");
}

export { KEYMAP_GROUPS };
