// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : tree.js
// Description : Provides file tree rendering, filtering, and selection logic.
// -----------------------------------------------------------------------------
import { navigateTo } from "./nav.js";
import { shouldUseVirtualScroll, createTreeScroller } from "./virtual-scroll.js";
import { ensureMonacoLoaded, createMonacoEditor } from "../editor/editor.js";
import { logit } from "../lib/status.js";

const TREE_EXP_KEY = "kodex.tree.expanded";

// Virtual scrolling state
let treeScroller = null;

function flattenTree(nodes, depth = 0, out = []) {
  for (const node of nodes) {
    out.push({
      path: node.path,
      name: node.name,
      isDir: node.type === "dir",
      depth
    });
    if (node.children && node.children.length) {
      flattenTree(node.children, depth + 1, out);
    }
  }
  return out;
}

function readExpanded() {
  try { const raw = localStorage.getItem(TREE_EXP_KEY); return raw ? new Set(JSON.parse(raw)) : new Set(); } catch { return new Set(); }
}
function writeExpanded(set) {
  try { localStorage.setItem(TREE_EXP_KEY, JSON.stringify(Array.from(set))); } catch { }
}

function emitTreeExpansionChanged() {
  try {
    window.dispatchEvent(new CustomEvent("kodex:tree-expansion-changed"));
  } catch { }
}

function collectExpandablePaths(nodes, out = new Set()) {
  for (const node of nodes || []) {
    if (!node) continue;
    if (node.type === "dir" && Array.isArray(node.children) && node.children.length > 0) {
      out.add(node.path);
      collectExpandablePaths(node.children, out);
    }
  }
  return out;
}

let selectedItem = null;

// Helper: detect mobile view
function isMobileView() {
  return window.innerWidth <= 768;
}

export function renderTree(data, container, autoExpandParents = false) {
  // Virtual scrolling path for large trees
  if (shouldUseVirtualScroll(data.length)) {
    const flat = flattenTree(data);
    if (!treeScroller) {
      treeScroller = createTreeScroller(container);
    }
    treeScroller.setItems(flat, (item) => {
      const li = document.createElement("li");
      li.className = `tree-item ${item.isDir ? "folder" : "file"}`;
      li.dataset.path = item.path;

      const content = document.createElement("div");
      content.className = "tree-item-content";
      content.style.paddingLeft = `${item.depth * 16}px`;

      const icon = document.createElement("span");
      icon.className = `tree-icon ${item.isDir ? "is-dir" : "is-file"}`;

      const name = document.createElement("span");
      name.className = "tree-name";
      name.textContent = item.name;

      content.appendChild(icon);
      content.appendChild(name);
      li.appendChild(content);

      li.addEventListener("click", (e) => {
        e.stopPropagation();
        selectItem(li);
        if (!item.isDir) {
          if (isMobileView()) {
            const url = new URL("viewport.html", location.href);
            url.searchParams.set("path", item.path);
            window.open(url.toString(), "_blank", "noopener");
          } else {
            ensureMonacoLoaded()
              .then(() => createMonacoEditor())
              .then(() => navigateTo(item.path, null, null, { record: true }))
              .catch(e => logit.error('TREE', `Error opening file: ${e?.message || e}`));
          }
        }
      });

      return li;
    });
    return;
  }

  const expandedSet = readExpanded();
  container.innerHTML = "";
  data.forEach(item => {
    const li = document.createElement("li");
    li.classList.add(item.type === "dir" ? "folder" : "file");
    li.dataset.path = item.path;

    if (item.type === "dir") {
      const arrow = document.createElement("span");
      arrow.classList.add("arrow");

      const nameSpan = document.createElement("span");
      nameSpan.classList.add("name");
      nameSpan.textContent = item.name;

      li.appendChild(arrow);
      li.appendChild(nameSpan);

      const subUl = document.createElement("ul");
      subUl.style.display = "none";

      const persistedExpanded = expandedSet.has(item.path);
      if ((autoExpandParents && item.children && item.children.length > 0) || persistedExpanded) {
        li.classList.add("expanded");
        subUl.style.display = "block";
      }

      li.addEventListener("click", (e) => {
        e.stopPropagation();
        if (li.classList.contains("expanded")) {
          li.classList.remove("expanded");
          subUl.style.display = "none";
          // persist collapsed
          try {
            const s = readExpanded(); s.delete(item.path); writeExpanded(s);
          } catch { }
        } else {
          li.classList.add("expanded");
          subUl.style.display = "block";
          // persist expanded
          try {
            const s = readExpanded(); s.add(item.path); writeExpanded(s);
          } catch { }
        }
        // Update shading & context after toggling
        markActiveContext();
        updateTreeShadingFallback();
        emitTreeExpansionChanged();
      });

      if (item.children && item.children.length) renderTree(item.children, subUl, autoExpandParents);
      li.appendChild(subUl);
    } else {
      const nameSpan = document.createElement("span");
      nameSpan.classList.add("name");
      nameSpan.textContent = item.name;
      li.appendChild(nameSpan);

      li.addEventListener("click", (e) => {
        e.stopPropagation();
        selectItem(li);

        if (isMobileView()) {
          // On mobile → open directly in viewport.html (new tab)
          const url = new URL("viewport.html", location.href);
          url.searchParams.set("path", item.path);
          window.open(url.toString(), "_blank", "noopener");
        } else {
          // Desktop → navigate in-app editor
          ensureMonacoLoaded()
            .then(() => createMonacoEditor())
            .then(() => navigateTo(item.path, null, null, { record: true }))
            .catch(e => logit.error('TREE', `Error opening file: ${e?.message || e}`));
        }
      });
    }

    container.appendChild(li);
  });

  // Initial pass
  markActiveContext();
  updateTreeShadingFallback();
}

function selectItem(li) {
  if (selectedItem) selectedItem.classList.remove("selected");
  selectedItem = li;
  selectedItem.classList.add("selected");
  // Refresh active-context markers whenever selection changes
  markActiveContext();
  updateTreeShadingFallback();
}

/**
 * Mark all expanded folder ancestors of the selected item as .active-context.
 * Clears the class from everyone else.
 */
function markActiveContext() {
  // Clear all
  document.querySelectorAll("#file-tree li.folder.active-context")
    .forEach(n => n.classList.remove("active-context"));

  if (!selectedItem) return;

  // Walk up from the selected item, mark expanded folder ancestors
  let node = selectedItem;
  while (node && node !== document.getElementById("file-tree")) {
    if (node.classList?.contains?.("folder") && node.classList.contains("expanded")) {
      node.classList.add("active-context");
    }
    node = node.parentElement?.closest?.("li.folder");
  }
}

/**
 * JS fallback (for browsers without :has()):
 * Shade only the deepest expanded folder within the .active-context chain.
 * Applies .shade-block to that folder.
 */
function updateTreeShadingFallback() {
  // Remove any previous fallback shade
  document.querySelectorAll("#file-tree li.folder.shade-block")
    .forEach(n => n.classList.remove("shade-block"));

  const activeFolders = Array.from(document.querySelectorAll("#file-tree li.folder.expanded.active-context"));
  if (activeFolders.length === 0) return;

  // The deepest one is the farthest from the root; pick the one with no active-context child
  let deepest = null;
  for (const f of activeFolders) {
    const hasActiveChild = f.querySelector(":scope > ul > li.folder.expanded.active-context");
    if (!hasActiveChild) { deepest = f; break; }
  }
  (deepest || activeFolders[activeFolders.length - 1])?.classList.add("shade-block");
}

export function searchTree(query, nodes) {
  const results = [];
  for (const node of nodes) {
    const nameMatch = node.name.toLowerCase().includes(query);
    if (node.type === "dir") {
      const childMatches = searchTree(query, node.children || []);
      if (nameMatch || childMatches.length > 0) {
        results.push({ ...node, children: nameMatch ? node.children : childMatches });
      }
    } else if (nameMatch) {
      results.push(node);
    }
  }
  return results;
}

export function expandAllTreeNodes(nodes, container) {
  const expanded = collectExpandablePaths(nodes);
  writeExpanded(expanded);
  if (container) {
    container.querySelectorAll("li.folder").forEach((folder) => {
      folder.classList.add("expanded");
      const childList = Array.from(folder.children).find((child) => child.tagName === "UL");
      if (childList) childList.style.display = "block";
    });
    markActiveContext();
    updateTreeShadingFallback();
  }
  emitTreeExpansionChanged();
}

export function collapseAllTreeNodes(container) {
  writeExpanded(new Set());
  if (container) {
    container.querySelectorAll("li.folder").forEach((folder) => {
      folder.classList.remove("expanded");
      const childList = Array.from(folder.children).find((child) => child.tagName === "UL");
      if (childList) childList.style.display = "none";
    });
    markActiveContext();
    updateTreeShadingFallback();
  }
  emitTreeExpansionChanged();
}

export function getTreeExpansionState(nodes) {
  const allPaths = collectExpandablePaths(nodes);
  const total = allPaths.size;
  if (total === 0) {
    return { total: 0, expanded: 0, fullyExpanded: false, fullyCollapsed: true };
  }

  const persisted = readExpanded();
  let expanded = 0;
  for (const path of allPaths) {
    if (persisted.has(path)) expanded += 1;
  }

  return {
    total,
    expanded,
    fullyExpanded: expanded === total,
    fullyCollapsed: expanded === 0
  };
}
