// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : tags.js
// Description : File tags panel grouping and rendering logic — symbol data
//               comes live from GET /api/v1/symbols/file, never client-side
//               regex parsing.
// -----------------------------------------------------------------------------
import { getSymbolsForFile, isNotReadyError } from "../api/api.js";
import { escapeHtml, joinContinuedLines, unquote, splitMakeArgs, basename } from "../lib/utils.js";
import { statusCenter, logit } from "../lib/status.js";
import { navigateTo } from "./nav.js";
import { getEditor, getActivePath, getActiveTab, blinkLine } from "../editor/editor.js";
import { getPreviewOn } from "./preview.js";
import { createTocController, extractHeadings, isMarkdownPath } from "./toc.js";
import { setProgress } from "./progress.js";
import {
  initWorkspacePanel,
  getWorkspacePanelElements,
  WORKSPACE_PROGRESS_ID,
  renderCollapsibleGroups,
  bindWorkspaceSearchControls
} from "./workspace.js";

const collapsedTagSections = new Map(); // path -> Set(sectionTitle)
const LS_COLLAPSED = "kodex.workspace-panel.tags.collapsed";
let tocController = null;

function ensureTocController() {
  if (tocController) return tocController;
  const listElement = document.getElementById("workspace-tags-list");
  const filterInputElement = document.getElementById("workspace-tags-filter");
  const filterButtonElement = document.getElementById("workspace-tags-go-btn");
  if (!listElement) return null;

  tocController = createTocController({
    listElement,
    filterInputElement,
    filterButtonElement,
    getPreviewOn,
    getPreviewFrame: () => document.getElementById("preview-frame"),
    onEditorHeadingNavigate: (heading) => {
      const editor = getEditor();
      if (!editor || !heading?.line) return;
      editor.revealLineInCenter(heading.line);
      editor.setPosition({ lineNumber: heading.line, column: 1 });
      editor.focus();
      blinkLine(heading.line);
    }
  });

  return tocController;
}

function syncPreviewHeadingIds() {
  ensureTocController()?.syncPreviewHeadingIds();
}

function loadCollapsedFromStorage() {
  try {
    const raw = localStorage.getItem(LS_COLLAPSED);
    if (!raw) return;
    const obj = JSON.parse(raw);
    for (const [path, sections] of Object.entries(obj || {})) {
      const s = new Set(Object.keys(sections || {}).filter(k => sections[k]));
      collapsedTagSections.set(path, s);
    }
  } catch (e) { /* ignore */ }
}

function saveCollapsedToStorage() {
  try {
    const out = {};
    for (const [path, set] of collapsedTagSections.entries()) {
      out[path] = {};
      for (const title of set) out[path][title] = true;
    }
    localStorage.setItem(LS_COLLAPSED, JSON.stringify(out));
  } catch (e) { /* ignore */ }
}

function isSectionCollapsed(path, title) {
  return (collapsedTagSections.get(path) || new Set()).has(title);
}

function setSectionCollapsed(path, title, collapsed) {
  const next = collapsedTagSections.get(path) || new Set();
  if (collapsed) next.add(title);
  else next.delete(title);
  collapsedTagSections.set(path, next);
  saveCollapsedToStorage();
}

loadCollapsedFromStorage();

function renderTagRow(sym, path) {
  const li = document.createElement("li");
  li.className = "workspace-item";

  if (sym._type === "include") {
    const icon = (sym.lang === "python") ? "codicon-symbol-namespace"
      : (sym.lang === "js/ts") ? "codicon-symbol-module"
        : (sym.lang === "shell") ? "codicon-terminal"
          : (sym.lang === "make") ? "codicon-gear"
            : "codicon-symbol-file";
    const label = sym.name + (sym.kind ? `  (${sym.kind})` : "");
    li.innerHTML = `<span class="codicon ${icon}"></span><span class="label">${escapeHtml(label)}</span>`;
    li.title = `${sym.lang || "include"} • ${sym.kind || ""}`;
    li.addEventListener("click", async () => {
      const target = resolveIncludedTarget(sym.name, path);
      if (target) {
        await navigateTo(target, null, null, { record: true });
        logit.info("WORKSP", `Opened ${sym.name}`);
        statusCenter(`Opened included/imported: ${sym.name}`);
        return;
      }
      if (getActivePath() !== path) {
        await navigateTo(path, sym.line, null, { record: true });
      } else if (sym.line) {
        const ed = getEditor();
        ed.revealLineInCenter(sym.line);
        ed.setPosition({ lineNumber: sym.line, column: 1 });
        ed.focus();
        blinkLine(sym.line);
      }
      logit.info("WORKSP", "No target found. Jumped to include/import");
      statusCenter(`Jumped to include/import line for ${sym.name}`);
    });
    return li;
  }

  const k = (sym.kind || "").toLowerCase();
  const isFuncLike = (k === "function" || k === "method" || k === "prototype");
  const iconClass = isFuncLike ? "codicon-symbol-method" : "codicon-symbol-property";

  let label = sym.name;
  if (sym.is_decl) label += " (decl)";

  li.innerHTML = `<span class="codicon ${iconClass}"></span><span class="label">${escapeHtml(label)}</span>`;
  li.title = `${sym.kind || "symbol"}${sym.scope ? " — " + sym.scope : ""}`;
  li.addEventListener("click", async () => {
    statusCenter(`File Tags jump: ${sym.name}`);
    await navigateTo(path, sym.line || null, null, { record: true });
  });

  return li;
}

export async function renderFileTags(path) {
  const els = getWorkspacePanelElements();
  const progressId = els?.tags?.progressId || WORKSPACE_PROGRESS_ID;
  const list = els?.tags?.results;
  if (!list) return;

  setProgress(progressId, 10);
  list.innerHTML = "";

  if (!path) {
    ensureTocController()?.setHeadings([], { silentEmpty: true });
    setProgress(progressId, null);
    statusCenter("File Tags: No file");
    return;
  }

  const tab = getActiveTab();
  const isMarkdown = isMarkdownPath(path || tab?.path || tab?.name || "");
  if (isMarkdown) {
    const headings = tab ? await extractHeadings(tab.content || "") : [];
    ensureTocController()?.setHeadings(headings, { silentEmpty: false });
    syncPreviewHeadingIds();
    setProgress(progressId, 100);
    setTimeout(() => setProgress(progressId, null), 150);
    statusCenter(`File Tags updated (${headings.length} headings)`);
    return;
  }

  ensureTocController()?.setHeadings([], { silentEmpty: true });

  let fileSyms = [];
  let indexNotReady = false;
  try {
    const resp = await getSymbolsForFile(path);
    fileSyms = resp.results || [];
  } catch (e) {
    if (isNotReadyError(e)) {
      // Distinct from "this file genuinely has zero symbols" -- tracked
      // here (not surfaced via a scary error) so the panel's own closing
      // statusCenter message below can tell the user this is temporary.
      indexNotReady = true;
    } else {
      logit.warn("TAGS", `Failed to fetch symbols for ${path}: ${e?.message || e}`);
    }
  }

  const editor = getEditor();
  const model = editor?.getModel?.();
  const currentTab = getActiveTab();
  const activeTabName = currentTab ? currentTab.name : "";
  const includes = (getActivePath() === path) ? parseIncludesFromModel(model, activeTabName) : [];

  const macros = [], globals = [], classes = [], functions = [];
  for (const s of fileSyms) {
    const kind = (s.kind || "").toLowerCase();

    if (kind === "macro" || kind === "define" || kind === "preproc") { macros.push(s); continue; }

    if (kind === "function" || kind === "method" || kind === "prototype") {
      functions.push(s);
      continue;
    }

    if (kind === "class" || kind === "struct" || kind === "union" || kind === "enum" || kind === "typedef" || kind === "interface") {
      classes.push(s); continue;
    }

    if (kind === "variable" || kind === "var") {
      const sk = (s.scope_kind || "").toLowerCase();
      if (!sk || (sk !== "function" && sk !== "method")) { globals.push(s); continue; }
    }
  }

  const filter = (els?.tags?.filter?.value || "").trim().toLowerCase();
  const filterText = (txt) => String(txt || "").toLowerCase().includes(filter);
  const maybeFilter = (arr, key = "name") => (!filter ? arr : arr.filter(s =>
    filterText(s[key]) || filterText(s.kind) || filterText(s.scope) || filterText(s.language)));

  const includesFiltered = !filter
    ? includes
    : includes.filter(inc => filterText(inc.name) || filterText(inc.kind) || filterText(inc.lang));

  const sections = [
    {
      title: "File Included",
      icon: "codicon-symbol-file",
      items: includesFiltered.map(inc => ({ _type: "include", name: inc.name, line: inc.line, lang: inc.lang, kind: inc.kind }))
    },
    { title: "Macros", icon: "codicon-symbol-misc", items: maybeFilter(macros) },
    { title: "Global variables", icon: "codicon-symbol-variable", items: maybeFilter(globals) },
    { title: "Classes", icon: "codicon-symbol-class", items: maybeFilter(classes) },
    { title: "Functions", icon: "codicon-symbol-method", items: maybeFilter(functions) }
  ];

  const totalShown = sections.reduce((acc, sec) => acc + (sec.items?.length || 0), 0);

  renderCollapsibleGroups(
    list,
    sections,
    (sym) => renderTagRow(sym, path),
    filter ? `No symbols match "${filter}".` : "No symbols.",
    {
      isCollapsed: (group) => isSectionCollapsed(path, group.title),
      onToggle: (group, collapsed) => {
        setSectionCollapsed(path, group.title, collapsed);
      },
      emptyClassName: "workspace-empty"
    }
  );

  setProgress(progressId, 100);
  setTimeout(() => setProgress(progressId, null), 150);
  statusCenter(
    indexNotReady
      ? "File Tags unavailable — index still building"
      : `File Tags updated (${totalShown} symbols${includes.length ? `, ${includes.length} includes/imports` : ''})`,
  );
}

export function resolveIncludedTarget(name/*, currentFilePath*/) {
  const all = Array.from(document.querySelectorAll("#file-tree li.file")).map(li => li.dataset?.path).filter(Boolean);
  const nameNorm = name.replace(/\\/g, '/');
  const bn = '/' + basename(nameNorm);
  const suffixMatches = all.filter(p => p.endsWith(bn));
  return suffixMatches[0] || null;
}

export function parseIncludesFromModel(model, filename) {
  if (!model) return [];
  const text = model.getValue();
  const rawLines = text.split(/\r?\n/);
  const lines = joinContinuedLines(rawLines);
  const results = [];

  const lowerName = (filename || "").toLowerCase();
  const ext = lowerName.includes('.') ? lowerName.split(".").pop() : lowerName;
  const looksMake = lowerName === 'makefile' || /\.mk$/.test(lowerName) || /\.mak$/.test(lowerName);

  const reCCompat = /^\s*#\s*include\s*([<"])\s*([^>"]+)\s*[>"]/;
  const rePyImport = /^\s*import\s+([A-Za-z_][\w\.]*(?:\s*,\s*[A-Za-z_][\w\.]*)*)/;
  const rePyFrom = /^\s*from\s+([A-Za-z_][\w\.]*)\s+import\s+([A-Za-z_\*\w\.,\s]+)/;
  const reESImportFrom = /^\s*import\s+.+?\s+from\s+['"]([^'"]+)['"]/;
  const reESImportOnly = /^\s*import\s+['"]([^'"]+)['"]\s*/;
  const reRequire = /(^|[^\w])require\s*\(\s*['"]([^'"]+)['"]\s*\)/;
  const reDynImport = /(^|[^\w])import\s*\(\s*['"]([^'"]+)\s*\)/;
  const reShellSource = /^\s*(?:\.|source)\s+([^\s#;]+)/;
  const reMkInclude = /^\s*(?:-?include|sinclude)\s+(.+?)\s*$/;
  const reMkAssign = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\+?=)\s*(.+?)\s*$/;

  const mkVars = {};
  if (looksMake) {
    for (const l of lines) {
      const m = reMkAssign.exec(l);
      if (m) {
        const key = m[1];
        const val = m[2];
        mkVars[key] = (mkVars[key] ? mkVars[key] + ' ' : '') + val;
      }
    }
  }
  const expandMakeVars = (s) => String(s).replace(/\$\(([^)]+)\)/g, (_, v) => mkVars[v] || '').replace(/\$\{([^}]+)\}/g, (_, v) => mkVars[v] || '');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/\b(c|h)(pp|xx)?$/.test(ext)) {
      const m = reCCompat.exec(line);
      if (m) { results.push({ lang: "c/cpp", name: m[2], line: i + 1, kind: "include" }); continue; }
    }
    if (ext === "py" || ext === "pyw") {
      let m = rePyImport.exec(line);
      if (m) { for (const mod of m[1].split(",").map(s => s.trim()).filter(Boolean)) results.push({ lang: "python", name: mod, line: i + 1, kind: "import" }); continue; }
      m = rePyFrom.exec(line);
      if (m) { const base = m[1]; for (const nm of m[2].split(",").map(s => s.trim()).filter(Boolean)) results.push({ lang: "python", name: `${base} → ${nm}`, line: i + 1, kind: "from-import" }); continue; }
    }
    if (["js", "ts", "jsx", "tsx", "mjs", "cjs"].includes(ext)) {
      let m = reESImportFrom.exec(line);
      if (m) { results.push({ lang: "js/ts", name: m[1], line: i + 1, kind: "import-from" }); continue; }
      m = reESImportOnly.exec(line);
      if (m) { results.push({ lang: "js/ts", name: m[1], line: i + 1, kind: "import" }); continue; }
      m = reRequire.exec(line);
      if (m) { results.push({ lang: "js/ts", name: m[2], line: i + 1, kind: "require" }); continue; }
      m = reDynImport.exec(line);
      if (m) { results.push({ lang: "js/ts", name: m[2], line: i + 1, kind: "dynamic-import" }); continue; }
    }
    if (["sh", "bash", "zsh", "ksh"].includes(ext) || /(^|\.)bash(rc|_profile)?$/.test(lowerName)) {
      const m = reShellSource.exec(line);
      if (m) { results.push({ lang: "shell", name: m[1], line: i + 1, kind: "source" }); continue; }
    }
    if (looksMake) {
      const mInc = reMkInclude.exec(line);
      if (mInc) {
        const expanded = expandMakeVars(mInc[1]);
        const args = splitMakeArgs(expanded);
        for (const a of args) { if (!a || /[%*?]/.test(a)) continue; results.push({ lang: "make", name: a, line: i + 1, kind: "include" }); }
        continue;
      }
    }
  }
  return results;
}

function bindFileTagsFilterListener() {
  initWorkspacePanel();
  ensureTocController();
  const els = getWorkspacePanelElements();
  const el = els?.tags?.filter;
  const goIcon = document.getElementById("workspace-tags-go-btn");

  if (el && !el.dataset.bound) {
    el.dataset.bound = "1";
    el.addEventListener("input", () => {
      const p = getActivePath();
      const tab = getActiveTab();
      if (p && isMarkdownPath(p || tab?.path || tab?.name || "")) {
        ensureTocController()?.applyFilter();
        return;
      }
      if (p) renderFileTags(p).catch(e => logit('ERROR', 'TAGS', `Failed rendering tags: ${e?.message}`));
    });
  }

  bindWorkspaceSearchControls({
    queryInput: el,
    goButton: goIcon,
    historyContext: "tags-filter",
    onRun: () => {
      const p = getActivePath();
      if (p) renderFileTags(p).catch(e => logit('ERROR', 'TAGS', `Failed rendering tags: ${e?.message}`));
    }
  });
}

window.addEventListener("message", (event) => {
  try {
    if (event?.data?.type === "kodex-md-ready") {
      syncPreviewHeadingIds();
    }
  } catch {
    // Ignore malformed message payloads from other frames.
  }
});

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bindFileTagsFilterListener);
} else {
  bindFileTagsFilterListener();
}
