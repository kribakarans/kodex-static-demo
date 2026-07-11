// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : workspace.js
// Description : Provides shared workspace panel tab and control management.
// -----------------------------------------------------------------------------

import { logit } from "../lib/status.js";
import { escapeHtml, shortenPath } from "../lib/utils.js";

const WORKSPACE_TABS = ["xref", "tags", "grep"];
export const WORKSPACE_PROGRESS_ID = "workspace-progress";
const CACHE_CAP = 1000;
const queryCache = new Map();

const LS_COL_WIDTHS = "kodex.workspace.col-widths";
const LS_SEARCH_HISTORY = "kodex.search-history";
const HISTORY_MAX_PER_CONTEXT = 20;

let columnWidths = {
  xref: 300, // px
  grep: 300  // px
};

const resizerUpdateFns = [];

let initialized = false;
let activeTab = "tags";
let savedPanelWidth = null;
let currentHistoryDropdown = null; // Track open dropdown

function panelEl() {
  return document.getElementById("workspace-panel");
}

function tabButton(tab) {
  return document.getElementById(`workspace-tab-${tab}`);
}

function tabContainer(tab) {
  return document.getElementById(`workspace-${tab}-container`);
}

function syncPanelToggle(hidden) {
  const btn = document.getElementById("toggle-workspace-panel");
  if (!btn) return;
  if (!btn.classList.contains("codicon")) btn.classList.add("codicon");
  btn.classList.remove("codicon-layout-sidebar-right-off", "codicon-layout-sidebar-right");
  btn.classList.add(hidden ? "codicon-layout-sidebar-right-off" : "codicon-layout-sidebar-right");
  btn.title = hidden ? "Show Workspace panel" : "Hide Workspace panel";
  btn.setAttribute("aria-pressed", String(!hidden));
}

function getSearchHistory(context) {
  try {
    const key = `${LS_SEARCH_HISTORY}:${context}`;
    const json = localStorage.getItem(key);
    if (!json) return [];
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => typeof item === "string" ? item : item?.text)
      .filter((item) => typeof item === "string" && item.trim());
  } catch (e) {
    logit.warn('HIST', `Error loading history for ${context}: ${e?.message}`);
    return [];
  }
}

function setSearchHistory(context, history) {
  try {
    const key = `${LS_SEARCH_HISTORY}:${context}`;
    const limited = history.slice(0, HISTORY_MAX_PER_CONTEXT);
    localStorage.setItem(key, JSON.stringify(limited));
  } catch (e) {
    logit.warn('HIST', `Error saving history for ${context}: ${e?.message}`);
  }
}

function addToSearchHistory(context, query) {
  if (!query || !query.trim()) return;
  const trimmed = query.trim();
  let history = getSearchHistory(context);

  history = history.filter((item) => item !== trimmed);
  history.unshift(trimmed);

  setSearchHistory(context, history);
}

function renderHistoryDropdown(wrapper) {
  const input = wrapper.querySelector('input[type="text"]');
  const dropdown = wrapper.querySelector('.workspace-history-dropdown');
  if (!input || !dropdown) return 0;

  const context = wrapper.dataset.historyContext;
  let history = getSearchHistory(context);

  // Filter by current input value
  const currentValue = input.value.trim().toLowerCase();
  if (currentValue) {
    history = history.filter((item) => item.toLowerCase().includes(currentValue));
  }

  // Clear dropdown
  dropdown.innerHTML = '';

  if (history.length === 0) {
    dropdown.classList.remove('empty');
    return 0;
  }

  dropdown.classList.remove('empty');

  history.forEach((item, idx) => {
    const li = document.createElement('li');
    li.role = 'option';
    li.setAttribute('data-value', item);
    li.setAttribute('data-index', idx);

    const textSpan = document.createElement('span');
    textSpan.textContent = item;
    li.appendChild(textSpan);

    li.addEventListener('click', () => {
      input.value = item;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      hideHistoryDropdown(wrapper);
      input.focus();
    });

    dropdown.appendChild(li);
  });

  return history.length;
}

function showHistoryDropdown(wrapper) {
  const dropdown = wrapper.querySelector('.workspace-history-dropdown');
  if (!dropdown) return;

  // Close any other open dropdown
  if (currentHistoryDropdown && currentHistoryDropdown !== dropdown) {
    currentHistoryDropdown.style.display = 'none';
  }

  const itemCount = renderHistoryDropdown(wrapper);
  if (itemCount > 0) {
    dropdown.style.display = 'block';
    currentHistoryDropdown = dropdown;
    return;
  }

  hideHistoryDropdown(wrapper);
}

function hideHistoryDropdown(wrapper) {
  const dropdown = wrapper.querySelector('.workspace-history-dropdown');
  if (dropdown) {
    dropdown.style.display = 'none';
    if (currentHistoryDropdown === dropdown) {
      currentHistoryDropdown = null;
    }
  }
}

function bindSearchHistoryToInput(wrapper) {
  const input = wrapper.querySelector('input[type="text"]');
  const dropdown = wrapper.querySelector('.workspace-history-dropdown');
  if (!input || !dropdown) return;

  let selectedIndex = -1;

  input.addEventListener('focus', () => {
    selectedIndex = -1;
    showHistoryDropdown(wrapper);
  });

  input.addEventListener('input', () => {
    selectedIndex = -1;
    showHistoryDropdown(wrapper);
  });

  input.addEventListener('keydown', (e) => {
    if (dropdown.style.display === 'none') return;

    const items = Array.from(dropdown.querySelectorAll('li[role="option"]'));

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedIndex = Math.min(selectedIndex + 1, items.length - 1);
      updateSelectedItem(items, selectedIndex);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIndex = Math.max(selectedIndex - 1, -1);
      updateSelectedItem(items, selectedIndex);
    } else if (e.key === 'Enter') {
      if (selectedIndex >= 0 && items[selectedIndex]) {
        e.preventDefault();
        items[selectedIndex].click();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      selectedIndex = -1;
      hideHistoryDropdown(wrapper);
    }
  });

  document.addEventListener('click', (e) => {
    if (!wrapper.contains(e.target)) {
      hideHistoryDropdown(wrapper);
    }
  });

  function updateSelectedItem(items, idx) {
    items.forEach((li, i) => {
      li.setAttribute('aria-selected', String(i === idx));
      if (i === idx) {
        li.scrollIntoView({ block: 'nearest' });
      }
    });
    selectedIndex = idx;
  }
}

export function initSearchHistory() {
  document.querySelectorAll('.workspace-search-wrapper[data-history-context]').forEach(wrapper => {
    bindSearchHistoryToInput(wrapper);
  });
  logit.debug('HIST', 'Search history initialized');
}

export function initWorkspacePanel() {
  if (initialized) return;
  const panel = panelEl();
  if (!panel) return;

  WORKSPACE_TABS.forEach((tab) => {
    const btn = tabButton(tab);
    if (!btn || btn.dataset.bound === "1") return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      activateWorkspaceTab(tab);
    });
    btn.addEventListener("keydown", (e) => {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        activateWorkspaceTab(tab);
      }
    });
  });

  const selected = WORKSPACE_TABS.find((tab) => tabButton(tab)?.classList.contains("is-active")) || "tags";
  activeTab = selected;

  if (activeTab === "tags") {
    document.documentElement.style.setProperty('--right-pane', '15vw');
  }

  activateWorkspaceTab(activeTab);

  loadColumnWidths();
  initColumnResizers();
  initSearchHistory();

  initialized = true;
}

export function activateWorkspaceTab(tab, options = {}) {
  const shouldFocusInput = options?.focusInput === true;

  const panel = panelEl();
  if (!panel) return false;
  if (!WORKSPACE_TABS.includes(tab)) tab = "tags";

  const wasTagsActive = activeTab === "tags";
  const isTagsActive = tab === "tags";

  const rightPanel = document.getElementById("right");
  if (rightPanel) {
    if (isTagsActive && !wasTagsActive) {
      const currentWidth = getComputedStyle(document.documentElement).getPropertyValue('--right-pane').trim();
      if (currentWidth) {
        savedPanelWidth = currentWidth;
      }
      document.documentElement.style.setProperty('--right-pane', '15vw');
      logit.debug("WORKSP", `Switched to File Tags tab: width 15vw (saved: ${savedPanelWidth})`);
    } else if (!isTagsActive && wasTagsActive) {
      const restoreWidth = savedPanelWidth || '30vw';
      document.documentElement.style.setProperty('--right-pane', restoreWidth);
      logit.debug("WORKSP", `Switched from File Tags tab: restored width ${restoreWidth}`);
    }
  }

  WORKSPACE_TABS.forEach((name) => {
    const isActive = name === tab;
    const btn = tabButton(name);
    const container = tabContainer(name);
    btn?.classList.toggle("is-active", isActive);
    btn?.setAttribute("aria-selected", String(isActive));
    if (btn) btn.tabIndex = isActive ? 0 : -1;
    container?.classList.toggle("is-active", isActive);
  });

  activeTab = tab;

  const inputMap = {
    xref: "workspace-xref-query",
    grep: "workspace-grep-query",
    tags: "workspace-tags-filter"
  };
  const inputId = shouldFocusInput ? inputMap[tab] : null;
  if (inputId) {
    setTimeout(() => {
      const input = document.getElementById(inputId);
      if (input) input.focus();
    }, 0);
  }

  try {
    window.dispatchEvent(new Event("resize"));
  } catch { }

  logit.info("WORKSP", `Workspace tab active: ${tab}`);
  return true;
}

export function getActiveWorkspaceTab() {
  return activeTab;
}

export function revealWorkspacePanel() {
  const hasClass = document.body.classList.contains("workspace-hidden-user");
  if (!hasClass) return;
  document.body.classList.remove("workspace-hidden-user");
  syncPanelToggle(false);
  try {
    window.dispatchEvent(new Event("resize"));
  } catch { }
}

export function getWorkspacePanelElements() {
  return {
    panel: panelEl(),
    xref: {
      query: document.getElementById("workspace-xref-query"),
      fileScope: document.getElementById("workspace-xref-file-scope"),
      defs: document.getElementById("workspace-xref-filter-defs"),
      decls: document.getElementById("workspace-xref-filter-decls"),
      refs: document.getElementById("workspace-xref-filter-refs"),
      resultFilter: document.getElementById("workspace-xref-results-filter"),
      results: document.getElementById("workspace-xref-results"),
      progressId: WORKSPACE_PROGRESS_ID
    },
    tags: {
      filter: document.getElementById("workspace-tags-filter"),
      progressId: WORKSPACE_PROGRESS_ID,
      results: document.getElementById("workspace-tags-list")
    },
    grep: {
      query: document.getElementById("workspace-grep-query"),
      fileScope: document.getElementById("workspace-grep-file-scope"),
      resultFilter: document.getElementById("workspace-grep-results-filter"),
      results: document.getElementById("workspace-grep-results"),
      progressId: WORKSPACE_PROGRESS_ID
    }
  };
}

export function getWorkspaceQueryCache(key) {
  if (!queryCache.has(key)) return null;
  const value = queryCache.get(key);
  queryCache.delete(key);
  queryCache.set(key, value);
  return value;
}

export function setWorkspaceQueryCache(key, value) {
  if (!key) return;
  if (queryCache.has(key)) queryCache.delete(key);
  queryCache.set(key, value);
  while (queryCache.size > CACHE_CAP) {
    const oldest = queryCache.keys().next().value;
    queryCache.delete(oldest);
  }
}

export function getWorkspaceQueryCacheMeta() {
  return { size: queryCache.size, cap: CACHE_CAP };
}

export function updateWorkspaceResizerPositions() {
  resizerUpdateFns.forEach(fn => fn());
}

function bindElementOnce(el, binder) {
  if (!el || el.dataset.bound === "1") return false;
  el.dataset.bound = "1";
  binder(el);
  return true;
}

export function bindWorkspaceEnterKey(inputEl, onEnter) {
  bindElementOnce(inputEl, (el) => {
    el.addEventListener("keydown", async (e) => {
      if (e.key !== "Enter" || e.defaultPrevented) return;
      e.preventDefault();
      await onEnter(e);
    });
  });
}

export function bindWorkspaceAction(el, action) {
  bindElementOnce(el, (node) => {
    node.addEventListener("click", async (e) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      await action(e);
    });
    node.addEventListener("keydown", async (e) => {
      if ((e.key !== " " && e.key !== "Enter") || e.defaultPrevented) return;
      e.preventDefault();
      await action(e);
    });
  });
}

export function bindWorkspaceSearchControls({ queryInput, goButton, clearButton, onRun, onClear, historyContext, getHistoryValue }) {
  const runWithHistory = async (e) => {
    if (historyContext) {
      const value = typeof getHistoryValue === "function"
        ? getHistoryValue()
        : queryInput?.value;
      addToSearchHistory(historyContext, value);
    }
    await onRun(e);
  };

  if (queryInput && typeof onRun === "function") {
    bindWorkspaceEnterKey(queryInput, runWithHistory);
  }
  if (goButton && typeof onRun === "function") {
    bindWorkspaceAction(goButton, runWithHistory);
  }
  if (clearButton && typeof onClear === "function") {
    bindWorkspaceAction(clearButton, onClear);
  }
}

export function setWorkspaceSecondaryControlsVisible(containerOrId, visible, visibleDisplay = "flex") {
  const container = typeof containerOrId === "string"
    ? document.getElementById(containerOrId)
    : containerOrId;
  if (!container) return;

  const secondaryControls = container.querySelector(".workspace-secondary-controls");
  if (!secondaryControls) return;

  secondaryControls.style.display = visible ? visibleDisplay : "none";
  setTimeout(() => updateWorkspaceResizerPositions(), 0);
}

export function createWorkspacePathSnippetRow({ path, line = null, pattern = null, snippet = "", title = "", onSelect = null }) {
  if (!path) return null;

  const li = document.createElement("li");
  li.setAttribute("data-path", path);
  if (line) li.setAttribute("data-line", String(line));
  if (pattern) li.setAttribute("data-pattern", pattern);

  let content = String(snippet || "");
  if (content.length > 100) {
    content = content.substring(0, 100);
  }

  const right = line ? `:${line}` : "";
  li.innerHTML =
    `<span class="name">${escapeHtml(shortenPath(path))}${right}</span>` +
    `<span class="dim">${escapeHtml(content)}</span>`;

  li.title = title || content;
  li.addEventListener("click", async () => {
    if (typeof onSelect === "function") {
      await onSelect();
    }
  });
  return li;
}

export function renderCollapsibleGroups(listEl, groups, rowBuilder, emptyText, options = {}) {
  if (!listEl) return;
  listEl.innerHTML = "";

  let rendered = 0;
  for (const group of groups) {
    const items = group.items || [];
    if (!items.length) continue;

    rendered += items.length;

    const header = document.createElement("li");
    header.className = "workspace-section";
    header.setAttribute("role", "button");
    header.setAttribute("tabindex", "0");
    const hasIcon = typeof group.icon === "string" && group.icon.trim();
    header.innerHTML =
      `${hasIcon ? `<span class="codicon ${group.icon}"></span>` : ""}` +
      `<span class="section-title">${group.title}</span>`;

    const ul = document.createElement("ul");
    ul.className = "workspace-group";

    for (const item of items) {
      const row = rowBuilder(item, group);
      if (row) ul.appendChild(row);
    }

    const defaultCollapsed = typeof options.isCollapsed === "function"
      ? Boolean(options.isCollapsed(group))
      : false;
    header.setAttribute("aria-expanded", String(!defaultCollapsed));
    if (defaultCollapsed) {
      ul.classList.add("collapsed");
      header.classList.add("collapsed");
    }

    const toggle = () => {
      const collapsed = ul.classList.toggle("collapsed");
      header.classList.toggle("collapsed", collapsed);
      header.setAttribute("aria-expanded", String(!collapsed));
      if (typeof options.onToggle === "function") {
        options.onToggle(group, collapsed);
      }
    };

    header.addEventListener("click", (e) => {
      e.preventDefault();
      toggle();
    });
    header.addEventListener("keydown", (e) => {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        toggle();
      }
    });

    listEl.appendChild(header);
    listEl.appendChild(ul);
  }

  if (!rendered) {
    const li = document.createElement("li");
    li.className = options.emptyClassName || "empty";
    li.textContent = emptyText || "No results found.";
    listEl.appendChild(li);
  }
}
function loadColumnWidths() {
  try {
    const stored = localStorage.getItem(LS_COL_WIDTHS);
    if (stored) {
      const parsed = JSON.parse(stored);
      columnWidths = { ...columnWidths, ...parsed };
    }
  } catch (e) {
    logit.warn('WORKSP', `Failed to load column widths: ${e?.message}`);
  }
  applyColumnWidths();
}

function saveColumnWidths() {
  try {
    localStorage.setItem(LS_COL_WIDTHS, JSON.stringify(columnWidths));
  } catch (e) {
    logit.warn('WORKSP', `Failed to save column widths: ${e?.message}`);
  }
}

function applyColumnWidths() {
  ["xref", "grep"].forEach((target) => {
    const container = document.getElementById(`workspace-${target}-container`);
    if (container) {
      const width = columnWidths[target];
      container.style.setProperty('--workspace-col1-width', `${width}px`);
    }
  });
}

function initColumnResizers() {
  ["xref", "grep"].forEach((target) => {
    const container = document.getElementById(`workspace-${target}-container`);
    const resultsList = document.getElementById(`workspace-${target}-results`);
    if (!container || !resultsList) return;

    let isDragging = false;
    let startX = 0;
    let startWidth = columnWidths[target];

    const resizer = document.createElement("div");
    resizer.className = "workspace-column-resizer";
    resizer.setAttribute("data-target", target);
    resizer.title = "Drag to resize column";
    container.insertBefore(resizer, resultsList);

    const updateResizerPosition = () => {
      const listTop = resultsList.offsetTop;
      resizer.style.top = `${listTop}px`;
    };
    updateResizerPosition();
    resizerUpdateFns.push(updateResizerPosition);
    window.addEventListener("resize", updateResizerPosition);

    const onMouseDown = (e) => {
      isDragging = true;
      startX = e.clientX;
      startWidth = columnWidths[target];
      resizer.classList.add("dragging");
      document.body.style.cursor = "col-resize";
      e.preventDefault();
    };

    const onMouseMove = (e) => {
      if (!isDragging) return;
      const deltaX = e.clientX - startX;
      let newWidth = startWidth + deltaX;

      newWidth = Math.max(200, Math.min(600, newWidth));
      columnWidths[target] = newWidth;
      applyColumnWidths();
      e.preventDefault();
    };

    const onMouseUp = () => {
      if (!isDragging) return;
      isDragging = false;
      resizer.classList.remove("dragging");
      document.body.style.cursor = "";
      saveColumnWidths();
    };

    resizer.addEventListener("mousedown", onMouseDown);
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  });
}
