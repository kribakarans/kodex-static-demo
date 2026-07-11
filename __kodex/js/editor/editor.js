// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : editor.js
// Description : Monaco editor lifecycle, tabs, and navigation integration.
//               Go to definition/declaration/references are backed by
//               api.js — the backend's live index is the only source of
//               truth, never client-side inference.
// -----------------------------------------------------------------------------
import { statusCenter, updateCursorStatus, setFileStatus, toast, logit } from "../lib/status.js";
import { detectLanguageByFilename, getLanguageFromExt } from "../lib/lang.js";
import {
  getDefinition, getDeclaration, ApiError, isNotReadyError, isStaticUnavailableError,
  getCallHierarchyIncoming, getCallHierarchyOutgoing, getTypeHierarchySupertypes, getTypeHierarchySubtypes,
  getImplementations
} from "../api/api.js";
import { renderFileTags } from "../ui/tags.js";
import { updatePreviewButtonVisibility, applyPreviewVisibility, renderPreview, getPreviewOn, setPreviewOn } from "../ui/preview.js";
import {
  showDefinitionsInXrefPanel, showDeclarationsInXrefPanel, openXrefPanel, searchXrefSymbol,
  showCallHierarchyInXrefPanel, showTypeHierarchyInXrefPanel
} from "../ui/symbols.js";
import { navigateTo } from "../ui/nav.js";
import { registerMakefileLanguage } from "./language/makefile.js";
import { registerVimLanguage } from "./language/vim.js";
import { registerDiffLanguage, KODEX_DIFF_THEME } from "./language/diff.js";
import { initXrefToast, xrefToast } from "./xref-toast.js";
import { registerEditorSemanticKeymaps, registerEditorShellKeymaps } from "../lib/keymap.js";

let monacoLoadPromise = null;
let monacoLoaded = false;

// Matches api.js's own STATIC detection: kodex-static's generated index.html/
// viewport.html set window.KODEX_STATIC = true, and copy vendor/ under
// __kodex/ rather than serving it at the site root the way kodex-serve does
// (Flask's static_url_path=""). Monaco's AMD loader needs the right base
// path regardless of which mode rendered the current page.
const MONACO_VS_BASE =
  (typeof window !== "undefined" && window.KODEX_STATIC === true)
    ? "__kodex/vendor/monaco-editor/min/vs"
    : "/vendor/monaco-editor/min/vs";

/**
 * Ensures Monaco is loaded. Returns immediately if already loaded.
 * First call will trigger dynamic script loading.
 */
export function ensureMonacoLoaded() {
  if (monacoLoaded) return Promise.resolve();
  if (monacoLoadPromise) return monacoLoadPromise;

  monacoLoadPromise = new Promise((resolve, reject) => {
    if (!window.require) {
      const script = document.createElement('script');
      script.src = `${MONACO_VS_BASE}/loader.min.js`;
      script.onload = () => {
        require.config({ paths: { vs: MONACO_VS_BASE } });
        require(['vs/editor/editor.main'], () => {
          monacoLoaded = true;
          logit.info("MONACO", "Loaded successfully (lazy)");
          resolve();
        });
      };
      script.onerror = () => {
        logit.error("MONACO", "Failed to load");
        reject(new Error("Failed to load Monaco"));
      };
      document.head.appendChild(script);
    } else {
      require.config({ paths: { vs: MONACO_VS_BASE } });
      require(['vs/editor/editor.main'], () => {
        monacoLoaded = true;
        logit.info("MONACO", "Loaded successfully (lazy)");
        resolve();
      });
    }
  });

  return monacoLoadPromise;
}

/**
 * Preload Monaco in the background (doesn't block)
 */
export function preloadMonaco() {
  ensureMonacoLoaded().catch(err => logit.warn('MONACO', `Preload failed: ${err?.message || err}`));
}

// --- blink state
let __blinkDecorations = [];
let editor;
let editorCreatePromise = null;
let openTabs = [];
let activePath = null;

// Track recently closed tabs for reopening (keep last 10)
let closedTabs = [];
const MAX_CLOSED_TABS = 10;

// Persistence keys
const LS_OPEN_TABS = "kodex.openTabs";
const LS_ACTIVE_PATH = "kodex.activePath";

// limit of open tabs
const MAX_TABS = 7;
let hasSymbolCtx = null;

export function getEditor() { return editor; }
export function getActivePath() { return activePath; }
export function getActiveTab() { return openTabs.find(t => t.path === activePath) || null; }
export function getOpenTabs() { return openTabs; }

// Tab navigation helpers
export function switchToNextTab() {
  if (openTabs.length <= 1) return;
  const currentIndex = openTabs.findIndex(t => t.path === activePath);
  const nextIndex = (currentIndex + 1) % openTabs.length;
  setActiveTab(openTabs[nextIndex].path);
}

export function closeActiveTab() {
  if (activePath) closeTab(activePath);
}

export function switchToTabByIndex(index) {
  if (index < 0 || index >= openTabs.length) return;
  setActiveTab(openTabs[index].path);
}

export function reopenLastClosedTab() {
  if (closedTabs.length === 0) {
    toast("No recently closed tabs");
    return;
  }

  const lastClosed = closedTabs.pop();

  if (openTabs.find(t => t.path === lastClosed.path)) {
    toast(`${lastClosed.name} is already open`);
    setActiveTab(lastClosed.path);
    return;
  }

  navigateTo(lastClosed.path, null, null, { record: true });
  toast(`Reopened: ${lastClosed.name}`);
}

export function blinkLine(lineNumber) {
  if (!editor || !lineNumber || lineNumber < 1) return;
  try {
    __blinkDecorations = editor.deltaDecorations(
      __blinkDecorations,
      [{
        range: new monaco.Range(lineNumber, 1, lineNumber, 1),
        options: {
          isWholeLine: true,
          className: 'line-highlight',
          glyphMarginClassName: 'line-glyph',
          hoverMessage: { value: `Line ${lineNumber}` }
        }
      }]
    );
  } catch { }
}

// Keep active tab visible
function scrollActiveTabIntoView(tabEl) {
  const bar = document.getElementById("tabs");
  if (!bar || !tabEl) return;
  const br = bar.getBoundingClientRect();
  const er = tabEl.getBoundingClientRect();
  if (er.left < br.left) bar.scrollLeft += er.left - br.left - 16;
  else if (er.right > br.right) bar.scrollLeft += er.right - br.right + 16;
}

function enforceTabLimit() {
  while (openTabs.length >= MAX_TABS) {
    const victim = openTabs.find(t => t.path !== activePath) || openTabs[0];
    if (!victim) break;
    closeTab(victim.path);
  }
}

export function openTab(file, location) {
  const existing = openTabs.find(t => t.path === file.path);
  if (existing) { setActiveTab(existing.path, location || null); return; }

  enforceTabLimit();
  const tabEl = document.createElement("div");
  tabEl.className = "tab";
  tabEl.textContent = file.name;

  const closeBtn = document.createElement("span");
  closeBtn.className = "close";
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", (e) => { e.stopPropagation(); closeTab(file.path); });

  tabEl.appendChild(closeBtn);
  tabEl.addEventListener("click", () => setActiveTab(file.path));
  document.getElementById("tabs").appendChild(tabEl);

  openTabs.push({ path: file.path, name: file.name, content: file.content, tabEl });
  setActiveTab(file.path, location || null);
  scrollActiveTabIntoView(tabEl);
  try { localStorage.setItem(LS_OPEN_TABS, JSON.stringify(openTabs.map(t => t.path))); } catch (e) { }
}

export function closeTab(path) {
  const index = openTabs.findIndex(t => t.path === path);
  if (index !== -1) {
    const closedTab = { path: openTabs[index].path, name: openTabs[index].name };
    closedTabs.push(closedTab);
    if (closedTabs.length > MAX_CLOSED_TABS) closedTabs.shift();

    openTabs[index].tabEl.remove();
    openTabs.splice(index, 1);
    if (activePath === path && openTabs.length > 0) setActiveTab(openTabs[openTabs.length - 1].path);
    else if (openTabs.length === 0) {
      editor.setValue("");
      activePath = null;
      renderFileTags(null).catch(e => logit.error('EDITOR', `Failed to render file tags: ${e?.message}`));
      setFileStatus(null, null);
      setPreviewOn(false);
      applyPreviewVisibility();
      renderBreadcrumbs("");
    }
    try { localStorage.setItem(LS_OPEN_TABS, JSON.stringify(openTabs.map(t => t.path))); } catch (e) { }
  }
}

export function setActiveTab(path, location = null) {
  activePath = path;

  const activeFile = openTabs.find(t => t.path === path);
  if (!activeFile) return;

  for (const tab of openTabs) {
    const shouldBeActive = tab.path === path;
    const isActive = tab.tabEl.classList.contains("active");
    if (shouldBeActive !== isActive) {
      tab.tabEl.classList.toggle("active", shouldBeActive);
    }
  }

  if (!monacoLoaded || !editor) {
    logit.warn('EDITOR', `Monaco not ready, cannot set active tab for ${path}`);
    return;
  }

  const byName = detectLanguageByFilename(activeFile.name);
  const ext = activeFile.name.includes(".") ? activeFile.name.split(".").pop().toLowerCase() : activeFile.name.toLowerCase();
  let lang = byName || getLanguageFromExt(ext);

  try { monaco.editor.setModelLanguage(editor.getModel(), lang); }
  catch { lang = "plaintext"; monaco.editor.setModelLanguage(editor.getModel(), lang); }

  editor.setValue(activeFile.content);
  setFileStatus(activeFile.path, lang);
  updateCursorStatus(editor);
  renderFileTags(path).catch(e => logit.error('EDITOR', `Failed to render file tags: ${e?.message}`));

  const isMd = /\.md(?:|own)?$|\.markdown$/i.test(activeFile.name);
  if (isMd) {
    setPreviewOn(true);
    applyPreviewVisibility();
    updatePreviewButtonVisibility();
    renderPreview().catch(() => { });
  } else {
    updatePreviewButtonVisibility();
    if (getPreviewOn()) renderPreview().catch(() => { });
  }

  updateSymbolContext();
  renderBreadcrumbs(path);
  scrollActiveTabIntoView(activeFile.tabEl);

  try { localStorage.setItem(LS_ACTIVE_PATH, path); } catch (e) { }

  if (location) setTimeout(() => goToLocation(path, location.line), 0);
}

// Restore previously-open tabs (paths) and active file.
export async function restoreOpenTabs(navigateToFn) {
  try {
    const raw = localStorage.getItem(LS_OPEN_TABS);
    if (!raw) return;
    const paths = JSON.parse(raw) || [];
    for (const p of paths) {
      try {
        if (typeof navigateToFn === "function") {
          await navigateToFn(p, null, null, { record: false });
        }
      } catch (e) { /* ignore individual failures */ }
    }
    const active = localStorage.getItem(LS_ACTIVE_PATH);
    if (active) setActiveTab(active);
  } catch (e) { /* ignore */ }
}

export function createMonacoEditor() {
  if (editor) {
    logit.debug("MONACO", "Editor already created, skipping");
    return Promise.resolve();
  }
  // Concurrent callers (e.g. the bootstrap flow's README auto-open racing a
  // user's tree click before Monaco finishes loading) must await the same
  // in-flight creation, not each independently call require(...) -- that
  // would call monaco.editor.create() twice into the same #editor container.
  if (editorCreatePromise) return editorCreatePromise;

  editorCreatePromise = ensureMonacoLoaded().then(() => {
    return new Promise((resolve) => {
      logit.info("MONACO", "Creating editor instance...");
      const editorCreateStart = performance.now();

      if (!require.defined || !require.defined('vs/editor/editor.main')) {
        require.config({ paths: { 'vs': MONACO_VS_BASE } });
      }

      require(["vs/editor/editor.main"], function () {
        try { registerMakefileLanguage(monaco); }
        catch (e) { logit.warn('MONACO', `Makefile language registration failed: ${e?.message || e}`); }
        try { registerVimLanguage(monaco); }
        catch (e) { logit.warn('MONACO', `Vim language registration failed: ${e?.message || e}`); }
        // kodex-dark inherits every vs-dark rule (inherit: true, see
        // diff.js) and only adds diffAdded/diffRemoved/diffHunk/diffHeader/
        // diffMeta token colors -- every other language's appearance is
        // unaffected, since nothing else ever produces those token names.
        // Falls back to plain "vs-dark" if registration itself failed, so
        // a diff.js bug can never take down every other language's theme.
        let editorTheme = "vs-dark";
        try {
          registerDiffLanguage(monaco);
          editorTheme = KODEX_DIFF_THEME;
        } catch (e) {
          logit.warn('MONACO', `Diff language registration failed: ${e?.message || e}`);
        }

        const opts = {
          value: "",
          language: "plaintext",
          theme: editorTheme,
          automaticLayout: true,
          readOnly: true,
          wordWrap: "on",
          domReadOnly: true,
          minimap: { enabled: false }
        };

        editor = monaco.editor.create(document.getElementById("editor"), opts);
        const editorCreateTime = (performance.now() - editorCreateStart).toFixed(2);
        logit.info('MONACO', `Editor created (${editorCreateTime}ms)`);

        initXrefToast(editor);

        try {
          const edContainer = document.getElementById("editor");
          if (edContainer) {
            const persistentRo = new ResizeObserver(() => {
              try { editor.layout(); } catch (e) { }
            });
            persistentRo.observe(edContainer);
          }
        } catch (e) { /* ignore if ResizeObserver unavailable */ }

        hasSymbolCtx = editor.createContextKey("kodex.hasSymbol", false);
        updateSymbolContext();
        addContextMenuActions();

        editor.onDidChangeCursorPosition(() => {
          updateCursorStatus(editor);
          updateSymbolContext();
        });
        editor.onDidLayoutChange(() => updateCursorStatus(editor));

        wirePermalinkButton();
        wireCtrlClickDelegates();

        updateCursorStatus(editor);
        statusCenter("Editor ready");
        logit.info("MONACO", "Editor fully initialized and ready to use");
        resolve(editor);
      });
    });
  });

  return editorCreatePromise;
}

function goToLocation(path, line = null) {
  if (typeof line === "number" && line > 0) {
    editor.revealLineInCenter(line);
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.focus();
    blinkLine(line);
    updateCursorStatus(editor);
  }
}

function buildViewportUrl(path, line = null) {
  const u = new URL("viewport.html", location.href);
  u.searchParams.set("path", path);
  if (line && Number(line) > 0) u.searchParams.set("line", String(Number(line)));
  return u.toString();
}

function wirePermalinkButton() {
  const btn = document.getElementById("editor-permalink");
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (!activePath) return;
    const pos = editor?.getPosition?.();
    const line = pos?.lineNumber || null;
    const url = buildViewportUrl(activePath, line);
    (navigator.clipboard?.writeText(url) || Promise.reject())
      .then(() => logit.info('EDITOR', `Permalink copied: ${url}`))
      .catch(() => logit.info('EDITOR', `Permalink: ${url}`));
  });
}

function openInViewport(path, line = null) {
  const href = buildViewportUrl(path, line);
  window.open(href, "_blank", "noopener");
}

function wireCtrlClickDelegates() {
  const tree = document.getElementById("file-tree");
  if (tree) {
    tree.addEventListener("click", (e) => {
      const li = e.target.closest("li[data-path]");
      if (!li) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (!ctrl) return;
      const path = li.getAttribute("data-path");
      e.preventDefault(); e.stopPropagation();
      openInViewport(path);
    }, true);
  }

  const hook = (id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("click", (e) => {
      const li = e.target.closest("li[data-path]");
      if (!li) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (!ctrl) return;
      const path = li.getAttribute("data-path");
      const lineAttr = li.getAttribute("data-line");
      const line = lineAttr ? Number(lineAttr) : null;
      e.preventDefault(); e.stopPropagation();
      openInViewport(path, line);
    }, true);
  };
  hook("workspace-xref-results");
  hook("workspace-grep-results");
  hook("workspace-tags-list");
  hook("symbol-results");
  hook("refs-results");
  hook("grep-results");
}

export function getWordUnderCursor() {
  const model = editor.getModel();
  const pos = editor.getPosition();
  if (!model || !pos) return null;
  const w = model.getWordAtPosition(pos);
  return w ? w.word : null;
}

function getCursorPosition() {
  const pos = editor?.getPosition?.();
  return pos ? { line: pos.lineNumber, column: pos.column } : { line: null, column: null };
}

/* ---------- Breadcrumbs ---------- */
function renderBreadcrumbs(path) {
  const el = document.getElementById("breadcrumbs");
  if (!el) return;
  el.innerHTML = "";
  if (!path) return;

  const parts = String(path).split("/").filter(Boolean);
  let accum = "";
  parts.forEach((seg, idx) => {
    accum += (idx ? "/" : "") + seg;
    const isLeaf = idx === parts.length - 1;
    const crumb = document.createElement("span");
    crumb.className = "crumb" + (isLeaf ? " leaf" : " clickable");
    crumb.textContent = seg;

    if (!isLeaf) {
      crumb.addEventListener("click", () => { expandFolderPath(accum); });
    } else {
      crumb.addEventListener("click", () => { document.getElementById("editor")?.focus(); });
    }

    el.appendChild(crumb);
    if (!isLeaf) {
      const sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "/";
      el.appendChild(sep);
    }
  });
}

function expandFolderPath(dirPath) {
  const li = document.querySelector(`#file-tree li.folder[data-path="${CSS.escape(dirPath)}"]`);
  if (!li) return;
  const sub = li.querySelector(":scope > ul");
  if (sub) {
    li.classList.add("expanded");
    sub.style.display = "block";
    li.scrollIntoView({ block: "nearest" });
  }
}

/* ---- Symbol context key ---- */
function isValidSymbol(word) {
  if (!word) return false;
  return /^(?:[A-Za-z_][A-Za-z0-9_]*)(?:::[A-Za-z_][A-Za-z0-9_]*)*$/.test(word);
}
function updateSymbolContext() {
  try {
    const w = getWordUnderCursor();
    hasSymbolCtx?.set(isValidSymbol(w));
  } catch { }
}

/* Context menu actions */
export function addContextMenuActions() {
  registerEditorSemanticKeymaps({
    editor,
    monaco,
    handlers: {
      gotoDefinitionAtCursor,
      gotoDeclarationAtCursor,
      findReferencesInFileAtCursor,
      findAllReferencesAtCursor,
      showCallersAtCursor,
      showCalleesAtCursor,
      showSupertypesAtCursor,
      showSubtypesAtCursor,
      showImplementationsAtCursor
    }
  });

  registerEditorShellKeymaps({ editor, monaco });
}

async function gotoDefinitionAtCursor() {
  const symbol = getWordUnderCursor();
  if (!symbol) return;

  const { line, column } = getCursorPosition();
  try {
    const { results } = await getDefinition({ symbol, file: activePath, line, column });

    if (results.length > 1) {
      xrefToast(`Multiple definitions for '${symbol}'. See XREF panel.`, "warn", 3000);
      await showDefinitionsInXrefPanel(symbol, results, "workspace");
      return;
    }

    const first = results[0];
    await navigateTo(first.path, first.line || null, null, { record: true });
    statusCenter(`Definition: ${symbol} → ${first.path}:${first.line || '?'}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      statusCenter(`No definition found for "${symbol}"`);
    } else if (isNotReadyError(e)) {
      statusCenter("Index is still building — try again shortly");
    } else {
      logit.warn('EDITOR', `gotoDefinition failed: ${e?.message || e}`);
      xrefToast(`Lookup failed for '${symbol}'`, "warn", 3000);
    }
  }
}

async function gotoDeclarationAtCursor() {
  const symbol = getWordUnderCursor();
  if (!symbol) return;

  const { line, column } = getCursorPosition();
  try {
    const { results } = await getDeclaration({ symbol, file: activePath, line, column });

    if (results.length > 1) {
      xrefToast(`Multiple declarations for '${symbol}'. See XREF panel.`, "warn", 3000);
      await showDeclarationsInXrefPanel(symbol, results, "workspace");
      return;
    }

    const first = results[0];
    await navigateTo(first.path, first.line || null, null, { record: true });
    statusCenter(`Declaration: ${symbol} → ${first.path}:${first.line || '?'}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      statusCenter(`No declaration found for "${symbol}"`);
    } else if (isNotReadyError(e)) {
      statusCenter("Index is still building — try again shortly");
    } else {
      logit.warn('EDITOR', `gotoDeclaration failed: ${e?.message || e}`);
      xrefToast(`Lookup failed for '${symbol}'`, "warn", 3000);
    }
  }
}

async function findReferencesInFileAtCursor() {
  const symbol = getWordUnderCursor();
  if (!symbol || !activePath) return;

  openXrefPanel("file");
  // searchXrefSymbol() -> runSearch() (symbols.js) handles its own errors
  // internally and sets its own statusCenter message on both success and
  // failure -- only overwrite it with this action's own message on
  // success, so a "still building"/failure message from runSearch() isn't
  // blindly discarded on the one path where it matters most.
  const ok = await searchXrefSymbol(symbol, "file");
  if (ok) statusCenter(`References in file: ${symbol}`);
  logit.info("EDITOR", `Find references in file for "${symbol}"`);
}

async function findAllReferencesAtCursor() {
  const symbol = getWordUnderCursor();
  if (!symbol) return;

  openXrefPanel("workspace");
  const ok = await searchXrefSymbol(symbol, "workspace");
  if (ok) statusCenter(`References in workspace: ${symbol}`);
  logit.info("EDITOR", `Find all references for "${symbol}"`);
}

/* Call & Type Hierarchy. One hop per request (docs/API.md), not the full
   transitive closure — each result can itself be re-invoked from the XREF
   panel to walk the graph further, same as any other symbol. */

async function showCallHierarchyAtCursor(direction) {
  const symbol = getWordUnderCursor();
  if (!symbol) return;

  const { line, column } = getCursorPosition();
  const fetcher = direction === "incoming" ? getCallHierarchyIncoming : getCallHierarchyOutgoing;
  try {
    const { results } = await fetcher({ symbol, file: activePath, line, column });
    await showCallHierarchyInXrefPanel(symbol, results, direction);
    const label = direction === "incoming" ? "Callers" : "Callees";
    statusCenter(`${label} of ${symbol}: ${results.length} result(s)`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      statusCenter(`No call hierarchy data for "${symbol}"`);
    } else if (isNotReadyError(e)) {
      statusCenter("Index is still building — try again shortly");
    } else if (isStaticUnavailableError(e)) {
      xrefToast(e.message, "warn", 3000);
    } else {
      logit.warn('EDITOR', `Call hierarchy lookup failed: ${e?.message || e}`);
      xrefToast(`Lookup failed for '${symbol}'`, "warn", 3000);
    }
  }
}

async function showTypeHierarchyAtCursor(direction) {
  const symbol = getWordUnderCursor();
  if (!symbol) return;

  const { line, column } = getCursorPosition();
  const fetcher = direction === "supertypes" ? getTypeHierarchySupertypes
    : direction === "implementations" ? getImplementations
    : getTypeHierarchySubtypes;
  try {
    const { results } = await fetcher({ symbol, file: activePath, line, column });
    await showTypeHierarchyInXrefPanel(symbol, results, direction);
    const label = direction === "supertypes" ? "Supertypes"
      : direction === "implementations" ? "Implementations"
      : "Subtypes";
    statusCenter(`${label} of ${symbol}: ${results.length} result(s)`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      statusCenter(`No type hierarchy data for "${symbol}"`);
    } else if (isNotReadyError(e)) {
      statusCenter("Index is still building — try again shortly");
    } else if (isStaticUnavailableError(e)) {
      xrefToast(e.message, "warn", 3000);
    } else {
      logit.warn('EDITOR', `Type hierarchy lookup failed: ${e?.message || e}`);
      xrefToast(`Lookup failed for '${symbol}'`, "warn", 3000);
    }
  }
}

function showCallersAtCursor() { return showCallHierarchyAtCursor("incoming"); }
function showCalleesAtCursor() { return showCallHierarchyAtCursor("outgoing"); }
function showSupertypesAtCursor() { return showTypeHierarchyAtCursor("supertypes"); }
function showSubtypesAtCursor() { return showTypeHierarchyAtCursor("subtypes"); }
function showImplementationsAtCursor() { return showTypeHierarchyAtCursor("implementations"); }
