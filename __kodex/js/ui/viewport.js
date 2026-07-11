// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : viewport.js
// Description : Standalone single-file viewport page bootstrap (opened via
//               ctrl-click / new-tab) — same live-API data model as app.js,
//               just a different bootstrap entry point.
// -----------------------------------------------------------------------------

import { createMonacoEditor, blinkLine, openTab, setActiveTab, switchToNextTab, closeActiveTab, reopenLastClosedTab, switchToTabByIndex } from "../editor/editor.js";
import { getFileContent, getTree } from "../api/api.js";
import { detectLanguageByFilename, getLanguageFromExt } from "../lib/lang.js";
import { statusCenter, logit, toast, updateDirStats } from "../lib/status.js";
import { applyPreviewVisibility, renderPreview, setPreviewOn, updatePreviewButtonVisibility, getPreviewOn, togglePreview } from "./preview.js";
import { renderFileTags } from "./tags.js";
import { openXrefPanel } from "./symbols.js";
import { openGrepPanel } from "./grep.js";
import { goBack, goForward, updateNavButtons } from "./nav.js";
import { activateWorkspaceTab } from "./workspace.js";
import { registerWindowKeymaps, setEditorShellKeymapHandlers } from "../lib/keymap.js";
import { clearCachedTree } from "../lib/cache.js";

const EAGER_TREE_DEPTH = 50;

let viewportEditor = null;
let viewportPath = null;
let scrollTowardsBottom = true;

async function loadFile(path) {
  const content = await getFileContent(path);
  const name = path.split("/").pop();
  return { name, path, content };
}

async function fetchFullTree() {
  const root = await getTree("", EAGER_TREE_DEPTH);
  return { items: root.children || [], meta: null };
}

async function refreshFileTags(path) {
  await renderFileTags(path).catch(e => logit.error('VIEWPORT', `Failed to render file tags: ${e?.message || e}`));
  const tagsList = document.getElementById("workspace-tags-list");
  const hasSymbols = tagsList && tagsList.children.length > 0;
  const toggleBtn = document.getElementById("toggle-workspace-panel");

  if (hasSymbols) {
    document.body.classList.remove("workspace-hidden-auto");
    toggleBtn?.classList.remove("toggle-hidden");
  } else {
    document.body.classList.add("workspace-hidden-auto");
    toggleBtn?.classList.add("toggle-hidden");
  }
}

function bindViewportFileTagsInteractions() {
  const list = document.getElementById("workspace-tags-list");
  if (!list) return;
  if (list.dataset.viewportBound) return;
  list.dataset.viewportBound = "1";

  const headers = Array.from(list.querySelectorAll('.workspace-section'));
  for (const header of headers) {
    const group = header.nextElementSibling;
    header.classList.remove('collapsed');
    header.setAttribute('aria-expanded', 'true');
    if (group) group.classList.remove('collapsed');

    const clone = header.cloneNode(true);
    header.replaceWith(clone);

    const toggle = () => {
      const isCollapsed = group && group.classList.toggle('collapsed');
      clone.classList.toggle('collapsed', !!isCollapsed);
      clone.setAttribute('aria-expanded', String(!isCollapsed));
      try { window.dispatchEvent(new Event('resize')); } catch (e) { }
    };
    clone.addEventListener('click', (e) => { e.preventDefault(); toggle(); });
    clone.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(); } });
  }
}

function getQueryParam(key) {
  return new URLSearchParams(location.search).get(key);
}

function isMobile() {
  return window.innerWidth <= 768;
}

function saveActiveTab() {
  const model = viewportEditor?.getModel();
  if (!model || !viewportPath) return;
  const blob = new Blob([model.getValue() ?? ""], { type: "text/plain;charset=utf-8" });
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(blob);
  anchor.download = viewportPath.split("/").pop() || "download.txt";
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 0);
  anchor.remove();
}

function toggleMinimap() {
  if (!viewportEditor) return;
  const current = viewportEditor.getOption(monaco.editor.EditorOption.minimap).enabled;
  viewportEditor.updateOptions({ minimap: { enabled: !current } });
}

function toggleWordWrap() {
  if (!viewportEditor) return;
  const current = viewportEditor.getOption(monaco.editor.EditorOption.wordWrap);
  const next = current === "on" ? "off" : "on";
  viewportEditor.updateOptions({ wordWrap: next });
}

function openInNewTab() {
  if (!viewportPath) return;
  const url = new URL("viewport.html", location.href);
  url.searchParams.set("path", viewportPath);
  window.open(url.toString(), "_blank", "noopener");
}

function scrollToTop() {
  if (getPreviewOn()) {
    document.getElementById("preview-frame")?.contentWindow?.postMessage({ type: "scrollTop" }, "*");
  } else {
    viewportEditor?.setScrollPosition({ scrollTop: 0 });
  }
}

function scrollToBottom() {
  if (getPreviewOn()) {
    document.getElementById("preview-frame")?.contentWindow?.postMessage({ type: "scrollBottom" }, "*");
  } else {
    const model = viewportEditor?.getModel();
    if (model) viewportEditor?.revealLine(model.getLineCount());
  }
}

function updateScrollToggleTitle() {
  const btn = document.getElementById("scroll-toggle");
  if (!btn) return;
  btn.title = scrollTowardsBottom ? "Scroll to bottom" : "Scroll to top";
}

function toggleScrollDirection() {
  if (scrollTowardsBottom) {
    scrollToBottom();
  } else {
    scrollToTop();
  }
  scrollTowardsBottom = !scrollTowardsBottom;
  updateScrollToggleTitle();
}

async function clearCacheAndReload() {
  try {
    logit.info('CACHE', 'Clearing application cache...');

    // Clear IndexedDB tree/UI-state cache. XREF data is never cached
    // client-side, so there's no symbols store to clear here.
    await clearCachedTree();

    for (const key of Object.keys(localStorage)) {
      try {
        localStorage.removeItem(key);
        logit.debug('CACHE', `Cleared localStorage: ${key}`);
      } catch (e) { }
    }

    toast('Cache cleared. Reloading page...', 'info');

    setTimeout(() => {
      window.location.reload();
    }, 500);
  } catch (e) {
    logit.error('CACHE', `Error clearing cache: ${e?.message}`);
    toast('Error clearing cache. Try refreshing the page.', 'error');
  }
}

function triggerEditorSearch() {
  if (!viewportEditor) return;
  viewportEditor.trigger('keyboard', 'actions.find', null);
}

function toggleViewportWorkspacePanel() {
  const btn = document.getElementById("toggle-workspace-panel");
  const hidden = document.body.classList.toggle("workspace-hidden-user");
  if (btn) {
    if (!btn.classList.contains("codicon")) btn.classList.add("codicon");
    btn.classList.remove("codicon-layout-sidebar-right-off", "codicon-layout-sidebar-right");
    btn.classList.add(hidden ? "codicon-layout-sidebar-right-off" : "codicon-layout-sidebar-right");
    btn.title = hidden ? "Show Workspace panel" : "Hide Workspace panel";
    btn.setAttribute("aria-pressed", String(!hidden));
  }
  try { window.dispatchEvent(new Event('resize')); } catch (e) { }
}

const VIEWPORT_KEYMAP_HANDLERS = Object.freeze({
  saveActiveTab,
  openXrefWorkspace: () => openXrefPanel("workspace", { focusSearch: true }),
  openXrefFile: () => openXrefPanel("file", { focusSearch: true }),
  openGrepWorkspace: () => openGrepPanel("workspace", { focusSearch: true }),
  openGrepFile: () => openGrepPanel("file", { focusSearch: true }),
  reopenLastClosedTab,
  switchToNextTab,
  closeActiveTab,
  toggleWorkspacePanel: toggleViewportWorkspacePanel,
  activateWorkspaceTagsTab: () => activateWorkspaceTab("tags"),
  togglePreview,
  toggleMinimap,
  toggleWordWrap,
  openInNewTab,
  goBack,
  goForward,
  switchToTabByIndex,
  clearCacheAndReload,
  triggerEditorSearch
});

window.addEventListener("load", async () => {
  viewportPath = getQueryParam("path");
  const line = Number(getQueryParam("line") || 0);

  if (!viewportPath) {
    statusCenter("No file specified in URL");
    return;
  }

  setEditorShellKeymapHandlers(VIEWPORT_KEYMAP_HANDLERS);

  const ed = await createMonacoEditor();
  viewportEditor = ed;

  if (isMobile()) {
    ed.updateOptions({ minimap: { enabled: false }, wordWrap: "on" });
    logit.info("", "Mobile viewport: minimap OFF, word wrap ON, soft keyboard disabled");
    statusCenter("Mobile mode: minimap OFF, wrap ON, read-only");
  }

  const oldToggle = document.getElementById("toggle-workspace-panel");
  if (oldToggle) {
    const clone = oldToggle.cloneNode(true);
    clone.classList.remove("codicon-layout-sidebar-right-off");
    clone.classList.add("codicon-layout-sidebar-right");
    clone.setAttribute("aria-pressed", "true");
    oldToggle.replaceWith(clone);
  }

  logit.info("TREE", "Loading tree for viewport...");
  const treeStart = performance.now();
  try {
    const payload = await fetchFullTree();
    const items = Array.isArray(payload?.items) ? payload.items : [];
    updateDirStats(payload?.meta || null, items);
    const treeMs = (performance.now() - treeStart).toFixed(2);
    logit.info("TREE", `Loaded (${treeMs}ms)`);
  } catch (err) {
    updateDirStats(null, []);
    logit.warn("TREE", `Load error: ${err?.message || err}`);
  }

  try {
    const file = await loadFile(viewportPath);
    let lang = detectLanguageByFilename(file.name);
    if (!lang) {
      const ext = file.name.includes(".") ? file.name.split(".").pop().toLowerCase() : "";
      lang = getLanguageFromExt(ext);
    }

    openTab(file);
    setActiveTab(file.path);
    monaco.editor.setModelLanguage(ed.getModel(), lang);

    await refreshFileTags(file.path);
    bindViewportFileTagsInteractions();

    if (line > 0) {
      ed.revealLineInCenter(line);
      ed.setPosition({ lineNumber: line, column: 1 });
      blinkLine(line);
    }

    statusCenter(`Opened ${file.name}`);

  } catch (e) {
    logit.error('VIEWPT', `Viewport load failed: ${e?.message || e}`);
    statusCenter("Error loading file: " + e.message);
  }

  const bindToolbar = (toolbarEl) => toolbarEl?.addEventListener("click", async (e) => {
    const target = e.target.closest("span[id]");
    if (!target) return;

    const handlers = {
      "editor-minimap": toggleMinimap,
      "editor-wrap": toggleWordWrap,
      "editor-preview": () => {
        const on = !getPreviewOn();
        setPreviewOn(on);
        applyPreviewVisibility();
        if (on) renderPreview().catch(() => { });
      },
      "editor-save": saveActiveTab,
      "editor-search": triggerEditorSearch,
      "scroll-toggle": toggleScrollDirection,
      "editor-copy-path": () => {
        if (!viewportPath) return;
        navigator.clipboard.writeText(viewportPath)
          .then(() => toast('File path copied to clipboard', 'info'))
          .catch(() => toast('Failed to copy path', 'error'));
      },
      "clear-cache": clearCacheAndReload,
    };

    const handler = handlers[target.id];
    if (handler) {
      e.preventDefault();
      handler(e);
    }
  });

  bindToolbar(document.getElementById("editor-toolbar"));

  document.getElementById("toggle-workspace-panel")?.addEventListener("click", () => {
    toggleViewportWorkspacePanel();
  });

  registerWindowKeymaps({ handlers: VIEWPORT_KEYMAP_HANDLERS });

  updateNavButtons();
  applyPreviewVisibility();
  updatePreviewButtonVisibility();
  updateScrollToggleTitle();
});
