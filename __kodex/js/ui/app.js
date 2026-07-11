// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : app.js
// Description : Main workspace bootstrap and event wiring. Tree data comes
//               from a single eager api.getTree() call, fetching the whole
//               tree up front rather than depth-scoped per expand -- what
//               virtual-scroll and full-tree client-side search both
//               depend on.
// -----------------------------------------------------------------------------
import {
  createMonacoEditor, getEditor, getActiveTab, restoreOpenTabs, preloadMonaco, ensureMonacoLoaded,
  switchToNextTab, closeActiveTab, reopenLastClosedTab, switchToTabByIndex,
} from "../editor/editor.js";
import { renderTree, searchTree, expandAllTreeNodes, collapseAllTreeNodes, getTreeExpansionState } from "./tree.js";
import { getTree } from "../api/api.js";
import { toast, statusCenter, logit, updateDirStats } from "../lib/status.js";
import { navigateTo, goBack, goForward, updateNavButtons } from "./nav.js";
import { openXrefPanel } from "./symbols.js";
import { applyPreviewVisibility, updatePreviewButtonVisibility, renderPreview, setPreviewOn, getPreviewOn, togglePreview } from "./preview.js";
import { openGrepPanel } from "./grep.js";
import { getCachedTree, cacheTree, clearCachedTree } from "../lib/cache.js";
import { toggleWorkspacePanel } from "./layout.js";
import { activateWorkspaceTab } from "./workspace.js";
import { registerWindowKeymaps, setEditorShellKeymapHandlers } from "../lib/keymap.js";
import { initDiagnostics } from "./diagnostics.js";

// Fetch depth for the single eager tree call — generous enough to cover
// realistic repo nesting in one request, matching the original's "whole
// tree up front" model that virtual-scroll and file-search depend on.
const EAGER_TREE_DEPTH = 50;

let scrollTowardsBottom = true;

function saveActiveTab() {
  const tab = getActiveTab();
  if (!tab) return;
  const blob = new Blob([tab.content ?? ""], { type: "text/plain;charset=utf-8" });
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(blob);
  anchor.download = tab.name || "download.txt";
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 0);
  anchor.remove();
}

async function clearCacheAndReload() {
  try {
    logit.info('CACHE', 'Clearing application cache...');

    // Clear IndexedDB tree/UI-state cache. XREF data is never cached
    // client-side (see docs/ARCHITECTURE.md's Frontend Cache & State), so
    // there's no symbols store to clear here.
    await clearCachedTree();

    for (const key of Object.keys(localStorage)) {
      try {
        localStorage.removeItem(key);
        logit.debug('CACHE', `Cleared localStorage: ${key}`);
      } catch (e) { }
    }

    toast('Cache cleared. Reloading page...', 'info');
    setTimeout(() => { window.location.reload(); }, 500);
  } catch (e) {
    logit.error('CACHE', `Error clearing cache: ${e?.message}`);
    toast('Error clearing cache. Try refreshing the page.', 'error');
  }
}

function triggerEditorSearch() {
  const editor = getEditor();
  if (!editor) return;
  editor.trigger('keyboard', 'actions.find', null);
}

function toggleMinimap() {
  const editor = getEditor();
  if (!editor) return;
  const current = editor.getOption(monaco.editor.EditorOption.minimap).enabled;
  editor.updateOptions({ minimap: { enabled: !current } });
}

function toggleWordWrap() {
  const editor = getEditor();
  if (!editor) return;
  const current = editor.getOption(monaco.editor.EditorOption.wordWrap);
  const next = current === "on" ? "off" : "on";
  editor.updateOptions({ wordWrap: next });
}

function scrollToTop() {
  if (getPreviewOn()) {
    document.getElementById("preview-frame")?.contentWindow?.postMessage({ type: "scrollTop" }, "*");
  } else {
    getEditor()?.setScrollPosition({ scrollTop: 0 });
  }
}

function scrollToBottom() {
  if (getPreviewOn()) {
    document.getElementById("preview-frame")?.contentWindow?.postMessage({ type: "scrollBottom" }, "*");
  } else {
    const editor = getEditor();
    if (!editor) return;
    const model = editor.getModel();
    if (model) editor.revealLine(model.getLineCount());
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

function openInNewTab() {
  const tab = getActiveTab();
  if (!tab) return;
  const url = new URL("viewport.html", location.href);
  url.searchParams.set("path", tab.path);
  window.open(url.toString(), "_blank", "noopener");
}

const APP_KEYMAP_HANDLERS = Object.freeze({
  saveActiveTab,
  openXrefWorkspace: () => openXrefPanel("workspace", { focusSearch: true }),
  openXrefFile: () => openXrefPanel("file", { focusSearch: true }),
  openGrepWorkspace: () => openGrepPanel("workspace", { focusSearch: true }),
  openGrepFile: () => openGrepPanel("file", { focusSearch: true }),
  reopenLastClosedTab,
  switchToNextTab,
  closeActiveTab,
  toggleWorkspacePanel,
  activateWorkspaceTagsTab: () => activateWorkspaceTab("tags"),
  togglePreview,
  toggleMinimap,
  toggleWordWrap,
  openInNewTab,
  goBack,
  goForward,
  switchToTabByIndex
});

setEditorShellKeymapHandlers(APP_KEYMAP_HANDLERS);

function isMobileView() {
  return window.innerWidth <= 768;
}

function findReadme(tree) {
  const readmeNames = [
    "README.md", "INDEX.md",
    "README.txt", "INDEX.txt",
    "README", "INDEX",
    "readme.md", "index.md",
    "readme.txt", "index.txt",
    "readme", "index"
  ];

  for (const node of tree) {
    if (node.type === "file" && readmeNames.includes(node.name)) {
      return node;
    }
  }

  return null;
}

async function fetchFullTree() {
  const root = await getTree("", EAGER_TREE_DEPTH);
  return { items: root.children || [], meta: null };
}

// Recursive structural equality over two tree-node arrays, comparing every
// node's name/path/type (and size for files) at every depth -- a
// top-level-only comparison would miss a file added/removed/renamed
// inside an already-existing subdirectory, leaving the stale cached tree
// rendered indefinitely after a background refresh.
function treesEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (!x || !y) return false;
    if (x.path !== y.path || x.name !== y.name || x.type !== y.type) return false;
    if (x.type === "file" && x.size !== y.size) return false;

    const xHasChildren = Array.isArray(x.children);
    const yHasChildren = Array.isArray(y.children);
    if (xHasChildren !== yHasChildren) return false;
    if (xHasChildren && !treesEqual(x.children, y.children)) return false;
  }
  return true;
}

window.addEventListener("load", async () => {
  const appStartTime = performance.now();

  logit.info("INIT", "═════════════════════════════════════════════════════════════════");
  logit.info("INIT", "Initializing Kodex XREF ...");
  logit.info("INIT", "═════════════════════════════════════════════════════════════════");

  const perf = window.__kodexPerf || (window.__kodexPerf = {});
  const treeEl = document.getElementById("file-tree");
  const skeletonEl = document.getElementById("tree-skeleton");
  const showTreeSkeleton = () => {
    skeletonEl?.classList.remove("hidden");
    treeEl?.classList.add("hidden-tree");
  };
  const hideTreeSkeleton = () => {
    skeletonEl?.classList.add("hidden");
    treeEl?.classList.remove("hidden-tree");
  };

  const syncTreeToggleButtons = (treeData) => {
    const expandBtn = document.getElementById("tree-expand-all");
    const collapseBtn = document.getElementById("tree-collapse-all");
    if (!expandBtn || !collapseBtn) return;

    const state = getTreeExpansionState(treeData || []);
    const showExpand = state.fullyCollapsed;

    expandBtn.classList.toggle("is-hidden", !showExpand);
    expandBtn.setAttribute("aria-hidden", String(!showExpand));
    expandBtn.tabIndex = showExpand ? 0 : -1;

    collapseBtn.classList.toggle("is-hidden", showExpand);
    collapseBtn.setAttribute("aria-hidden", String(showExpand));
    collapseBtn.tabIndex = showExpand ? -1 : 0;
  };

  statusCenter("Loading workspace…");
  showTreeSkeleton();
  perf.startMs = appStartTime;

  const treeStartTime = performance.now();
  let fullTree = [];
  let treeMeta = null;
  let usedCache = false;

  const renderTreeNow = (tree, label = "fresh") => {
    logit.info('TREE', `Rendering ${label} tree to DOM...`);
    const renderStart = performance.now();
    renderTree(tree, document.getElementById("file-tree"));
    syncTreeToggleButtons(tree);
    const renderTime = (performance.now() - renderStart).toFixed(2);
    perf.treeRenderMs = Number(renderTime);
    logit.info('TREE', `Rendered ${label} tree (${renderTime}ms)`);
    hideTreeSkeleton();
  };

  // 1a) Try cache first for instant warm start
  logit.info("CACHE", "Attempting to load cached tree...");
  const cacheStart = performance.now();
  try {
    const cached = await getCachedTree();
    if (cached?.items?.length) {
      fullTree = cached.items;
      treeMeta = cached.meta || null;
      usedCache = true;
      const cacheMs = (performance.now() - cacheStart).toFixed(2);
      perf.treeCacheMs = Number(cacheMs);
      logit.info('CACHE', `Cache hit: ${fullTree.length} items (${cacheMs}ms)`);
      renderTreeNow(fullTree, "cached");
      updateDirStats(treeMeta, fullTree);

      // Background refresh (non-blocking) — the tree is live data, so a
      // cached copy is only ever a first-paint shortcut, never trusted as
      // current without this immediate re-fetch.
      logit.info("TREE", "Fetching fresh tree in background...");
      const bgStart = performance.now();
      fetchFullTree()
        .then(async (freshTreeData) => {
          const bgFetchMs = (performance.now() - bgStart).toFixed(2);
          if (!freshTreeData || !Array.isArray(freshTreeData.items)) return;

          const freshItems = freshTreeData.items;
          const changed = !treesEqual(freshItems, fullTree);
          if (changed) {
            logit.info('TREE', `Tree updated in background (${freshItems.length} items, ${bgFetchMs}ms)`);
            fullTree = freshItems;
            treeMeta = freshTreeData.meta || null;
            renderTreeNow(fullTree, "fresh");
            updateDirStats(treeMeta, fullTree);
            await cacheTree({ items: freshItems, meta: treeMeta }).catch(e =>
              logit.warn('CACHE', `Failed to cache fresh tree: ${e?.message || e}`)
            );
          } else {
            logit.info('TREE', `Tree unchanged (${bgFetchMs}ms)`);
          }
        })
        .catch(e => logit.warn('TREE', `Background fetch failed: ${e?.message || e}`));
    }
  } catch (e) {
    logit.warn('CACHE', `Cache read failed: ${e?.message || e}`);
  }

  // 1b) Cache miss → fetch fresh tree
  if (!usedCache) {
    logit.info("TREE", "Fetching tree from backend...");
    const fetchStart = performance.now();

    try {
      const freshTreeData = await fetchFullTree();
      fullTree = freshTreeData.items || [];
      treeMeta = freshTreeData.meta || null;
      const treeFetchTime = (performance.now() - fetchStart).toFixed(2);
      perf.treeFetchMs = Number(treeFetchTime);
      logit.info('TREE', `Fetched ${fullTree.length} items (${treeFetchTime}ms)`);

      cacheTree({ items: fullTree, meta: treeMeta }).catch(e =>
        logit.warn('CACHE', `Failed to cache tree: ${e?.message || e}`)
      );

      renderTreeNow(fullTree, "fresh");
      updateDirStats(treeMeta, fullTree);
    } catch (error) {
      logit.error('TREE', `Failed to load: ${error?.message || error}`);
      toast("Failed to load file tree.", "error", 5000);
      statusCenter("ERROR: File tree not available");
      hideTreeSkeleton();
      updateDirStats(null, []);
    }
  }

  const treeTotal = (performance.now() - treeStartTime).toFixed(2);
  perf.treeTotalMs = Number(treeTotal);
  statusCenter("Ready - warming up editor…");
  logit.info('TREE', `Total time (fetch + render): ${treeTotal}ms`);

  // Restore tabs (low priority, but wait for Monaco to be ready)
  if (!isMobileView()) {
    logit.info("TABS", "Restoring open tabs (background)...");
    ensureMonacoLoaded()
      .then(() => createMonacoEditor())
      .then(() => restoreOpenTabs(navigateTo))
      .then(async () => {
        try {
          const restored = localStorage.getItem('kodex.openTabs');
          if (!restored || JSON.parse(restored).length === 0) {
            logit.info("README", "No saved tabs, auto-opening README...");
            const readme = findReadme(fullTree);
            if (readme) {
              logit.info('README', `Found README: ${readme.path}`);
              await navigateTo(readme.path, null, null, { record: false });

              const isMarkdown = readme.path.toLowerCase().match(/\.(md|markdown)$/i);
              if (isMarkdown) {
                logit.info("README", "Enabling preview for markdown...");
                setPreviewOn(true);
                applyPreviewVisibility();
                updatePreviewButtonVisibility();
                try {
                  await renderPreview();
                  logit.info("README", "Preview rendered successfully");
                } catch (previewErr) {
                  logit.warn('README', `Preview render failed: ${previewErr?.message || previewErr}`);
                }
              }

              statusCenter(`Opened: ${readme.path}`);
            } else {
              logit.info("README", "No README file found in workspace root");
            }
          }
        } catch (e) {
          logit.error('README', `Error in auto-open logic: ${e?.message || e}`);
        }
      })
      .catch(e => logit.error('TABS', `Restore failed: ${e?.message || e}`));
  }

  // Register file search listeners
  const searchToggle = document.getElementById("search-toggle");
  const expandAllToggle = document.getElementById("tree-expand-all");
  const collapseAllToggle = document.getElementById("tree-collapse-all");
  const searchInput = document.getElementById("file-search");

  window.addEventListener("kodex:tree-expansion-changed", () => {
    syncTreeToggleButtons(fullTree);
  });

  searchToggle?.addEventListener("click", () => {
    const show = searchInput.style.display === "none";
    searchInput.style.display = show ? "block" : "none";
    if (show) {
      searchInput.focus();
    } else {
      searchInput.value = "";
      renderTree(fullTree, document.getElementById("file-tree"), false);
      syncTreeToggleButtons(fullTree);
    }
  });

  searchInput?.addEventListener("input", function () {
    const query = this.value.trim().toLowerCase();
    if (!query) {
      renderTree(fullTree, document.getElementById("file-tree"), false);
      syncTreeToggleButtons(fullTree);
      statusCenter("File search cleared");
      return;
    }
    const filtered = searchTree(query, fullTree);
    renderTree(filtered, document.getElementById("file-tree"), true);
    syncTreeToggleButtons(fullTree);
    statusCenter(`File search: "${query}"`);
  });

  const bindAction = (el, action) => {
    if (!el || el.dataset.bound === "1") return;
    el.dataset.bound = "1";
    el.addEventListener("click", (e) => {
      e.preventDefault();
      action();
    });
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      action();
    });
  };

  bindAction(expandAllToggle, () => {
    expandAllTreeNodes(fullTree, document.getElementById("file-tree"));
    syncTreeToggleButtons(fullTree);
    statusCenter("Expanded all folders");
  });

  bindAction(collapseAllToggle, () => {
    collapseAllTreeNodes(document.getElementById("file-tree"));
    syncTreeToggleButtons(fullTree);
    statusCenter("Collapsed all folders");
  });

  syncTreeToggleButtons(fullTree);

  if (isMobileView()) {
    statusCenter("Mobile mode: editor disabled, use viewport");
    updateNavButtons();
    return;
  }

  // Preload Monaco after idle time
  if (typeof requestIdleCallback !== "undefined") {
    logit.info("MONACO", "Scheduling preload on browser idle...");
    requestIdleCallback(() => {
      logit.info("MONACO", "Browser idle detected, preloading Monaco...");
      preloadMonaco();
    }, { timeout: 2000 });
  }

  // Load Monaco on first file-tree click
  logit.info("MONACO", "Listening for first file click to load editor...");
  document.getElementById("file-tree").addEventListener("click", () => {
    logit.info("MONACO", "First file clicked, loading editor...");
    ensureMonacoLoaded()
      .then(() => createMonacoEditor())
      .catch(e => logit.error('MONACO', `Load error: ${e?.message || e}`));
  }, { once: true, capture: true });

  logit.info("EVENTS", "Setting up event delegation...");
  registerEventDelegation();
  logit.info("EVENTS", "Event delegation ready");

  updateNavButtons();
  applyPreviewVisibility();
  updatePreviewButtonVisibility();
  updateScrollToggleTitle();

  initDiagnostics();

  const totalTime = (performance.now() - appStartTime).toFixed(2);
  perf.appReadyMs = Number(totalTime);
});

function registerEventDelegation() {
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
        if (on) {
          renderPreview().catch(() => { });
        }
      },
      "editor-save": saveActiveTab,
      "editor-search": triggerEditorSearch,
      "scroll-toggle": toggleScrollDirection,
      "editor-copy-path": () => {
        const tab = getActiveTab();
        const path = tab?.path;
        if (!path) return;
        navigator.clipboard.writeText(path)
          .then(() => toast('File path copied to clipboard', 'info'))
          .catch(() => toast('Failed to copy path', 'error'));
      },
      "clear-cache": clearCacheAndReload,
      "open-repo": () => {
        const url = document.getElementById("open-repo")?.dataset?.url;
        if (url && url !== "#") window.open(url, "_blank", "noopener,noreferrer");
      },
      // USAGE.md is a frontend asset (kodex/webui/USAGE.md), not workspace
      // content — served as a plain static file, not through the
      // workspace-scoped tab/navigateTo mechanism. kodex-static copies it
      // under __kodex/ rather than the site root (see static_export.py).
      "open-help": () => {
        const base = (window.KODEX_STATIC === true) ? "__kodex/" : "/";
        window.open(`${base}USAGE.md`, "_blank", "noopener,noreferrer");
      },
    };

    const handler = handlers[target.id];
    if (handler) {
      e.preventDefault();
      handler(e);
    }
  });

  bindToolbar(document.getElementById("editor-toolbar"));
  bindToolbar(document.querySelector("#main-header #main-tools"));

  registerWindowKeymaps({ handlers: APP_KEYMAP_HANDLERS });
}
