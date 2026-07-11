// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : grep.js
// Description : Workspace grep search orchestration and result rendering —
//               backed by GET /api/v1/search/text (ripgrep), not a
//               client-side full-corpus scan.
// -----------------------------------------------------------------------------

import { searchText } from "../api/api.js";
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
  setWorkspaceSecondaryControlsVisible,
  createWorkspacePathSnippetRow,
  bindWorkspaceSearchControls
} from "./workspace.js";

const SCOPE = Object.freeze({ WORKSPACE: "workspace", FILE: "file" });

let initialized = false;
let grepState = {
  query: "",
  scope: SCOPE.WORKSPACE,
  results: []
};

function getScope(els) {
  return els?.grep?.fileScope?.checked ? SCOPE.FILE : SCOPE.WORKSPACE;
}

function cacheKey(query, scope, activePath) {
  const fileKey = scope === SCOPE.FILE ? (activePath || "") : "*";
  return `grep:${scope}:${fileKey}:${query}`;
}

function renderGrepResults() {
  const els = getWorkspacePanelElements();
  const list = els?.grep?.results;
  if (!list) return;

  const textFilter = (els?.grep?.resultFilter?.value || "").trim().toLowerCase();
  const items = !textFilter
    ? grepState.results
    : grepState.results.filter((item) => {
      const path = String(item.path || "").toLowerCase();
      const snippet = String(item.snippet || "").toLowerCase();
      return path.includes(textFilter) || snippet.includes(textFilter);
    });

  list.innerHTML = "";

  if (!items.length) {
    setWorkspaceSecondaryControlsVisible("workspace-grep-container", false);

    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "No matches found.";
    list.appendChild(li);
    return;
  }

  setWorkspaceSecondaryControlsVisible("workspace-grep-container", true);

  for (const item of items) {
    const snippet = item.snippet || "";
    const li = createWorkspacePathSnippetRow({
      path: item.path,
      line: item.line,
      snippet,
      title: snippet,
      onSelect: async () => {
        await navigateTo(item.path, item.line, null, { record: true });
      }
    });
    if (!li) continue;
    list.appendChild(li);
  }
}

function showHint() {
  const els = getWorkspacePanelElements();
  const list = els?.grep?.results;
  if (!list || list.children.length) return;

  setWorkspaceSecondaryControlsVisible("workspace-grep-container", false);

  const li = document.createElement("li");
  li.className = "empty";
  li.textContent = "Type text and press Enter";
  list.appendChild(li);
}

function clearGrepPanel() {
  const container = document.getElementById("workspace-grep-container");
  if (!container || !container.classList.contains("is-active")) return;

  container.querySelectorAll('input[type="text"]').forEach((input) => {
    input.value = "";
  });

  const els = getWorkspacePanelElements();
  if (els?.grep?.fileScope) {
    els.grep.fileScope.checked = false;
  }

  grepState = {
    query: "",
    scope: SCOPE.WORKSPACE,
    results: []
  };

  if (els?.grep?.results) {
    els.grep.results.innerHTML = "";
  }

  setWorkspaceSecondaryControlsVisible(container, false);

  setProgress(els?.grep?.progressId || WORKSPACE_PROGRESS_ID, null);
  statusCenter("Grep cleared");
}

async function runGrepSearch(query) {
  const els = getWorkspacePanelElements();
  if (!els?.grep?.results) return;

  const activePath = getActivePath();
  const scope = getScope(els);
  const progressId = els.grep.progressId || WORKSPACE_PROGRESS_ID;

  const cached = getWorkspaceQueryCache(cacheKey(query, scope, activePath));
  if (cached) {
    grepState = { query, scope, results: [...cached.results] };
    renderGrepResults();
    setProgress(progressId, null);
    statusCenter(`Grep (${scope === SCOPE.FILE ? "File" : "Workspace"}): ${query} (cache)`);
    return;
  }

  setProgress(progressId, 30);

  let found = [];
  try {
    const opts = { limit: 500 };
    if (scope === SCOPE.FILE && activePath) opts.includeGlob = activePath;
    const { results } = await searchText(query, opts);
    found = results.map((r) => ({ path: r.path, line: r.line, snippet: r.preview }));
  } catch (e) {
    logit.warn("WORKSP", `Grep query failed: ${e?.message || e}`);
    statusCenter(`Grep failed: ${e?.message || e}`);
    setProgress(progressId, null);
    return;
  }

  setProgress(progressId, 80);

  grepState = { query, scope, results: found };

  setWorkspaceQueryCache(cacheKey(query, scope, activePath), {
    results: found.map((row) => ({ ...row }))
  });

  renderGrepResults();
  setProgress(progressId, null);
  statusCenter(`Grep (${scope === SCOPE.FILE ? "File" : "Workspace"}): ${query} • ${found.length} match(es)`);
  logit.info("WORKSP", `Grep query "${query}" (${scope}) returned ${found.length} rows`);
}

function initializeGrepPanel() {
  if (initialized) return;
  initWorkspacePanel();

  const els = getWorkspacePanelElements();
  if (!els?.panel) return;

  const query = els?.grep?.query;
  const goIcon = document.getElementById("workspace-grep-go-btn");
  const clearIcon = document.getElementById("workspace-grep-clear-btn");
  const fileScope = els?.grep?.fileScope;
  const resultFilter = els?.grep?.resultFilter;

  bindWorkspaceSearchControls({
    queryInput: query,
    goButton: goIcon,
    clearButton: clearIcon,
    historyContext: "grep-query",
    onRun: async () => {
      const q = query?.value?.trim();
      if (!q) return;
      await runGrepSearch(q);
    },
    onClear: () => {
      clearGrepPanel();
    }
  });

  if (resultFilter && resultFilter.dataset.bound !== "1") {
    resultFilter.dataset.bound = "1";
    resultFilter.addEventListener("input", renderGrepResults);
  }

  if (fileScope && fileScope.dataset.bound !== "1") {
    fileScope.dataset.bound = "1";
    fileScope.addEventListener("change", () => {
      statusCenter(`Grep scope: ${fileScope.checked ? "File" : "Workspace"}`);
    });
  }

  showHint();
  initialized = true;
}

export function openGrepPanel(scope = SCOPE.WORKSPACE, opts = {}) {
  initializeGrepPanel();
  revealWorkspacePanel();
  activateWorkspaceTab("grep", { focusInput: opts?.focusSearch === true });

  const els = getWorkspacePanelElements();
  if (!els?.panel) return;

  const targetScope = scope === SCOPE.FILE ? SCOPE.FILE : SCOPE.WORKSPACE;
  if (els?.grep?.fileScope) {
    els.grep.fileScope.checked = targetScope === SCOPE.FILE;
  }

  showHint();
  statusCenter(`Grep scope: ${targetScope === SCOPE.FILE ? "File" : "Workspace"}`);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeGrepPanel);
} else {
  initializeGrepPanel();
}
