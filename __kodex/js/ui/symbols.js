// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : symbols.js
// Description : XREF symbol search panel state and interactions — backed
//               entirely by api.js's live definition/declaration/references
//               calls (name-only fallback mode), never client-side shards.
// -----------------------------------------------------------------------------

import { getDefinition, getDeclaration, getReferences, getFileContent, ApiError } from "../api/api.js";
import { limitConcurrency } from "../lib/utils.js";
import { statusCenter, logit } from "../lib/status.js";
import { navigateTo } from "./nav.js";
import { getActivePath } from "../editor/editor.js";
import { setProgress } from "./progress.js";
import {
  initWorkspacePanel,
  activateWorkspaceTab,
  revealWorkspacePanel,
  getWorkspacePanelElements,
  WORKSPACE_PROGRESS_ID,
  getWorkspaceQueryCache,
  setWorkspaceQueryCache,
  renderCollapsibleGroups,
  setWorkspaceSecondaryControlsVisible,
  createWorkspacePathSnippetRow,
  bindWorkspaceSearchControls
} from "./workspace.js";

const SCOPE = Object.freeze({ WORKSPACE: "workspace", FILE: "file" });
const DEFAULT_XREF_LABELS = Object.freeze({ defs: "Definitions", decls: "Declarations", refs: "References" });

let initialized = false;
let xrefState = {
  symbol: "",
  scope: SCOPE.WORKSPACE,
  defs: [],
  decls: [],
  refs: [],
  labels: DEFAULT_XREF_LABELS
};

// Name-only lookups (no cursor position available from this panel) that
// treat "not found" as an empty result instead of a hard failure — a
// symbol legitimately may have no declaration, no references, etc. A 503
// (index still building -- kodex/server/db.py's require_index_ready(), only
// possible in the brief window right after startup) degrades the same way:
// the Diagnostics Panel already explains why, so an empty "no results yet"
// is honest and avoids a scary unhandled-rejection console error here.
async function lookupOrEmpty(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 503)) return [];
    throw e;
  }
}

function sortRefs(list) {
  return list.sort((a, b) => {
    if (a.path < b.path) return -1;
    if (a.path > b.path) return 1;
    return (a.line || 0) - (b.line || 0);
  });
}

function normalizeXrefEntries(entries) {
  if (!Array.isArray(entries)) return [];
  return entries
    .filter((entry) => entry && entry.path)
    .map((entry) => ({
      path: entry.path,
      line: entry.line ?? null,
      dim: ""
    }));
}

function lineFromText(text, lineNum) {
  if (!text || !lineNum || lineNum < 1) return "";
  const lines = text.split(/\r?\n/);
  const idx = Math.min(lines.length, lineNum) - 1;
  return (lines[idx] || "").replace(/\t/g, "  ").trim();
}

function scopeLabel(scope) {
  return scope === SCOPE.FILE ? "File" : "Workspace";
}

function getScopeFromUI(els) {
  return els?.xref?.fileScope?.checked ? SCOPE.FILE : SCOPE.WORKSPACE;
}

function cacheKey(symbol, scope, activePath) {
  const pathKey = scope === SCOPE.FILE ? (activePath || "") : "*";
  return `xref:${scope}:${pathKey}:${symbol}`;
}

function liForEntry(entry) {
  const snippet = entry.snippet || entry.dim || "";
  return createWorkspacePathSnippetRow({
    path: entry.path,
    line: entry.line ?? null,
    snippet,
    title: snippet,
    onSelect: async () => {
      await navigateTo(entry.path, entry.line ?? null, null, { record: true });
    }
  });
}

function filterByText(items, text) {
  if (!text) return items;
  const q = text.toLowerCase();
  return items.filter((item) => {
    const path = String(item.path || "").toLowerCase();
    const snippet = String(item.snippet || item.dim || "").toLowerCase();
    return path.includes(q) || snippet.includes(q);
  });
}

function setXrefSecondaryControlsVisible(visible) {
  setWorkspaceSecondaryControlsVisible("workspace-xref-container", visible);
}

function setXrefTypeFilters(els, { defs = true, decls = true, refs = true }) {
  if (els?.xref?.defs) els.xref.defs.checked = defs;
  if (els?.xref?.decls) els.xref.decls.checked = decls;
  if (els?.xref?.refs) els.xref.refs.checked = refs;
}

function renderCurrentXrefResults() {
  const els = getWorkspacePanelElements();
  const list = els?.xref?.results;
  if (!list) return;

  const includeDefs = els?.xref?.defs?.checked ?? true;
  const includeDecls = els?.xref?.decls?.checked ?? true;
  const includeRefs = els?.xref?.refs?.checked ?? true;
  const textFilter = (els?.xref?.resultFilter?.value || "").trim();

  const labels = xrefState.labels || DEFAULT_XREF_LABELS;
  const groups = [];
  if (includeDefs) {
    groups.push({ title: labels.defs, items: filterByText(xrefState.defs, textFilter) });
  }
  if (includeDecls) {
    groups.push({ title: labels.decls, items: filterByText(xrefState.decls, textFilter) });
  }
  if (includeRefs) {
    groups.push({ title: labels.refs, items: filterByText(xrefState.refs, textFilter) });
  }

  const totalSourceRows = xrefState.defs.length + xrefState.decls.length + xrefState.refs.length;
  setXrefSecondaryControlsVisible(totalSourceRows > 0);

  renderCollapsibleGroups(list, groups, (entry) => liForEntry(entry), "No results found.");
}

async function addSnippets(entries, progressId, concurrency = 8) {
  if (!entries || entries.length === 0) {
    setProgress(progressId, null);
    return;
  }

  const byPath = new Map();
  for (const entry of entries) {
    if (!entry || !entry.path || !entry.line) continue;
    if (!byPath.has(entry.path)) byPath.set(entry.path, []);
    byPath.get(entry.path).push(entry);
  }

  const filePaths = Array.from(byPath.keys());
  if (!filePaths.length) {
    setProgress(progressId, null);
    return;
  }

  let done = 0;
  let lastProgressUpdate = 0;
  const total = filePaths.length;
  setProgress(progressId, 60);

  await limitConcurrency(filePaths.map((path) => async () => {
    try {
      const text = await getFileContent(path);
      for (const entry of byPath.get(path)) {
        entry.snippet = lineFromText(text, entry.line);
      }
    } catch { }
    finally {
      done += 1;
      if (done - lastProgressUpdate >= 5 || done === total) {
        setProgress(progressId, Math.min(95, Math.round((done / total) * 35) + 60));
        lastProgressUpdate = done;
      }
    }
  }), concurrency);

  setProgress(progressId, 100);
  setTimeout(() => setProgress(progressId, null), 250);
}

function updateQueryPlaceholder() {
  const els = getWorkspacePanelElements();
  if (!els?.xref?.query) return;
  els.xref.query.placeholder = "Search symbols ...";
}

function showInitialHint() {
  const els = getWorkspacePanelElements();
  const list = els?.xref?.results;
  if (!list || list.children.length) return;

  setXrefSecondaryControlsVisible(false);

  const hint = document.createElement("li");
  hint.className = "empty";
  hint.textContent = "Type symbol name and press Enter";
  list.appendChild(hint);
}

function clearXrefPanel() {
  const container = document.getElementById("workspace-xref-container");
  if (!container || !container.classList.contains("is-active")) return;

  container.querySelectorAll('input[type="text"]').forEach((input) => {
    input.value = "";
  });

  const els = getWorkspacePanelElements();
  if (els?.xref?.fileScope) {
    els.xref.fileScope.checked = false;
  }

  xrefState = {
    symbol: "",
    scope: SCOPE.WORKSPACE,
    defs: [],
    decls: [],
    refs: []
  };

  if (els?.xref?.results) {
    els.xref.results.innerHTML = "";
  }

  setXrefSecondaryControlsVisible(false);

  setProgress(els?.xref?.progressId || WORKSPACE_PROGRESS_ID, null);
  statusCenter("XREF cleared");
}

/**
 * Runs one XREF search and updates the panel/progress/status accordingly.
 * Returns true on success (including a cache hit), false if the query
 * failed -- callers that want to show their own status message (e.g.
 * editor.js's Find References actions) check this return value rather
 * than unconditionally overwriting whatever message this function itself
 * already set: on failure, this function's own "still building"/error
 * message must not be blindly discarded by the caller.
 */
async function runSearch(symbolName, scope) {
  const els = getWorkspacePanelElements();
  const activePath = getActivePath();
  const progressId = els?.xref?.progressId || WORKSPACE_PROGRESS_ID;

  const cached = getWorkspaceQueryCache(cacheKey(symbolName, scope, activePath));
  if (cached) {
    xrefState = {
      symbol: symbolName,
      scope,
      defs: [...(cached.defs || [])],
      decls: [...(cached.decls || [])],
      refs: [...(cached.refs || [])]
    };
    renderCurrentXrefResults();
    setProgress(progressId, null);
    statusCenter(`XREF (${scopeLabel(scope)}): ${symbolName} (cache)`);
    return true;
  }

  setProgress(progressId, 10);

  const fileScopeParam = scope === SCOPE.FILE ? activePath : undefined;

  // Resilience audit: this whole block had no try/catch at all -- a
  // genuine 500 (or a malformed-JSON response, api.js's MALFORMED_RESPONSE)
  // isn't 404/503 so lookupOrEmpty() below rethrows it, and with nothing
  // catching that here, it became an unhandled rejection, leaving the
  // progress bar stuck at 10% forever with no error message. The happy
  // path's own progress-clearing (addSnippets()'s trailing
  // setProgress(progressId, null), on a short delay so its 100% flash is
  // still visible) is untouched -- only the catch clears progress, so a
  // successful search's completion animation isn't cut short.
  try {
    const [defResult, declResult, refResult] = await Promise.all([
      lookupOrEmpty(() => getDefinition({ symbol: symbolName, file: fileScopeParam })),
      lookupOrEmpty(() => getDeclaration({ symbol: symbolName, file: fileScopeParam })),
      lookupOrEmpty(() => getReferences({ symbol: symbolName, file: fileScopeParam, scope, limit: 500 })),
    ]);

    setProgress(progressId, 55);

    const defArray = defResult.results || defResult || [];
    const declArray = declResult.results || declResult || [];
    const allRefs = refResult.results || refResult || [];

    let defs = defArray.map((d) => ({ path: d.path, line: d.line, dim: "" }));
    let decls = declArray.map((d) => ({ path: d.path, line: d.line, dim: "" }));
    let refs = allRefs.map((r) => ({ path: r.path, line: r.line, dim: "" }));

    refs = sortRefs(refs);

    xrefState = { symbol: symbolName, scope, defs, decls, refs };
    renderCurrentXrefResults();

    await addSnippets([...defs, ...decls, ...refs], progressId, 8);

    setWorkspaceQueryCache(cacheKey(symbolName, scope, activePath), {
      defs: defs.map((d) => ({ ...d })),
      decls: decls.map((d) => ({ ...d })),
      refs: refs.map((r) => ({ ...r }))
    });

    renderCurrentXrefResults();
    const total = defs.length + decls.length + refs.length;
    statusCenter(`XREF (${scopeLabel(scope)}): ${symbolName} • ${total} result(s)`);
    logit.info("WORKSP", `XREF query "${symbolName}" (${scope}) returned ${total} rows`);
    return true;
  } catch (e) {
    // lookupOrEmpty() above already absorbs 404/503 into an empty result
    // per-call (see its own comment) -- isNotReadyError(e) can never be
    // true here, since Promise.all only rejects for something none of the
    // three legs' lookupOrEmpty() calls swallowed (a genuine 500, a
    // network failure, or api.js's MALFORMED_RESPONSE for a truncated
    // JSON body).
    setProgress(progressId, null);
    logit.warn("WORKSP", `XREF query "${symbolName}" (${scope}) failed: ${e?.message || e}`);
    statusCenter(`XREF query failed for '${symbolName}'`);
    return false;
  }
}

function initializeXrefPanel() {
  if (initialized) return;
  initWorkspacePanel();

  const els = getWorkspacePanelElements();
  if (!els?.panel) return;

  const query = els?.xref?.query;
  const goIcon = document.getElementById("workspace-xref-go-btn");
  const clearIcon = document.getElementById("workspace-xref-clear-btn");
  const fileScope = els?.xref?.fileScope;
  const resultFilter = els?.xref?.resultFilter;
  const defs = els?.xref?.defs;
  const decls = els?.xref?.decls;
  const refs = els?.xref?.refs;

  bindWorkspaceSearchControls({
    queryInput: query,
    goButton: goIcon,
    clearButton: clearIcon,
    historyContext: "xref-query",
    onRun: async () => {
      await searchXrefSymbol();
    },
    onClear: () => {
      clearXrefPanel();
    }
  });

  if (fileScope && fileScope.dataset.bound !== "1") {
    fileScope.dataset.bound = "1";
    fileScope.addEventListener("change", () => {
      updateQueryPlaceholder();
      statusCenter(`XREF scope: ${fileScope.checked ? "File" : "Workspace"}`);
    });
  }

  if (resultFilter && resultFilter.dataset.bound !== "1") {
    resultFilter.dataset.bound = "1";
    resultFilter.addEventListener("input", renderCurrentXrefResults);
  }

  [defs, decls, refs].forEach((checkbox) => {
    if (!checkbox || checkbox.dataset.bound === "1") return;
    checkbox.dataset.bound = "1";
    checkbox.addEventListener("change", renderCurrentXrefResults);
  });

  updateQueryPlaceholder();
  showInitialHint();
  initialized = true;
}

export function openXrefPanel(scope = SCOPE.WORKSPACE, opts = {}) {
  initializeXrefPanel();
  revealWorkspacePanel();
  activateWorkspaceTab("xref", { focusInput: opts?.focusSearch === true });

  const els = getWorkspacePanelElements();
  if (!els?.panel) return;

  if (els?.xref?.fileScope) {
    els.xref.fileScope.checked = scope === SCOPE.FILE;
  }

  setXrefTypeFilters(els, { defs: true, decls: true, refs: true });

  updateQueryPlaceholder();
  showInitialHint();
  statusCenter(`XREF scope: ${scopeLabel(getScopeFromUI(els))}`);
}

/**
 * Returns true if the search succeeded, false if it failed (see
 * runSearch()'s docstring) -- callers that want their own status message
 * on top of this function's own (e.g. editor.js's Find References
 * actions) should only do so when this resolves true, so a failure
 * message isn't blindly overwritten.
 */
export async function searchXrefSymbol(symbolName, scopeOverride = null) {
  initializeXrefPanel();
  revealWorkspacePanel();
  activateWorkspaceTab("xref");

  const els = getWorkspacePanelElements();
  if (!els?.panel || !els?.xref?.query) return false;

  if (scopeOverride && els?.xref?.fileScope) {
    els.xref.fileScope.checked = scopeOverride === SCOPE.FILE;
  }

  const query = String(symbolName || els.xref.query.value || "").trim();
  if (!query) {
    showInitialHint();
    return false;
  }

  els.xref.query.value = query;
  const scope = getScopeFromUI(els);
  return runSearch(query, scope);
}

async function showXrefMatchesInPanel({
  symbolName,
  scope = SCOPE.WORKSPACE,
  defs = [],
  decls = [],
  refs = [],
  visibleGroups = { defs: true, decls: true, refs: true },
  labels = DEFAULT_XREF_LABELS
}) {
  initializeXrefPanel();
  revealWorkspacePanel();
  activateWorkspaceTab("xref");

  const els = getWorkspacePanelElements();
  if (!els?.panel) return 0;

  if (els?.xref?.fileScope) {
    els.xref.fileScope.checked = scope === SCOPE.FILE;
  }
  if (els?.xref?.query) {
    els.xref.query.value = String(symbolName || "");
  }
  if (els?.xref?.resultFilter) {
    els.xref.resultFilter.value = "";
  }

  const normalizedDefs = sortRefs(normalizeXrefEntries(defs));
  const normalizedDecls = sortRefs(normalizeXrefEntries(decls));
  const normalizedRefs = sortRefs(normalizeXrefEntries(refs));

  xrefState = {
    symbol: String(symbolName || ""),
    scope,
    defs: normalizedDefs,
    decls: normalizedDecls,
    refs: normalizedRefs,
    labels
  };

  setXrefTypeFilters(els, visibleGroups);
  renderCurrentXrefResults();

  const progressId = els?.xref?.progressId || WORKSPACE_PROGRESS_ID;
  await addSnippets([...normalizedDefs, ...normalizedDecls, ...normalizedRefs], progressId, 8);
  renderCurrentXrefResults();

  return normalizedDefs.length + normalizedDecls.length + normalizedRefs.length;
}

export async function showDefinitionsInXrefPanel(symbolName, definitions, scope = SCOPE.WORKSPACE) {
  return showXrefMatchesInPanel({
    symbolName,
    scope,
    defs: definitions,
    decls: [],
    refs: [],
    visibleGroups: { defs: true, decls: false, refs: false }
  });
}

export async function showDeclarationsInXrefPanel(symbolName, declarations, scope = SCOPE.WORKSPACE) {
  return showXrefMatchesInPanel({
    symbolName,
    scope,
    defs: [],
    decls: declarations,
    refs: [],
    visibleGroups: { defs: false, decls: true, refs: false }
  });
}

// --- Call & Type Hierarchy ---
// Reuses showXrefMatchesInPanel's exact result-list rendering (panel
// reveal, tab activation, snippet loading) -- only the single active
// group's label changes, via the "refs" slot (arbitrary choice among the
// three; only one is ever visible at once here).

export async function showCallHierarchyInXrefPanel(symbolName, results, direction) {
  const label = direction === "incoming" ? `Callers of "${symbolName}"` : `Callees of "${symbolName}"`;
  return showXrefMatchesInPanel({
    symbolName,
    scope: SCOPE.WORKSPACE,
    defs: [],
    decls: [],
    refs: results,
    visibleGroups: { defs: false, decls: false, refs: true },
    labels: { ...DEFAULT_XREF_LABELS, refs: label }
  });
}

export async function showTypeHierarchyInXrefPanel(symbolName, results, direction) {
  const label = direction === "supertypes" ? `Supertypes of "${symbolName}"`
    : direction === "implementations" ? `Implementations of "${symbolName}"`
    : `Subtypes of "${symbolName}"`;
  return showXrefMatchesInPanel({
    symbolName,
    scope: SCOPE.WORKSPACE,
    defs: [],
    decls: [],
    refs: results,
    visibleGroups: { defs: false, decls: false, refs: true },
    labels: { ...DEFAULT_XREF_LABELS, refs: label }
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeXrefPanel);
} else {
  initializeXrefPanel();
}
