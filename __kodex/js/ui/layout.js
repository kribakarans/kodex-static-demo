// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : layout.js
// Description : Provides resizable panel behavior and workspace layout controls.
// -----------------------------------------------------------------------------
import { getEditor } from "../editor/editor.js";
import { logit } from "../lib/status.js";

const STORAGE = {
  left: "ui:leftPaneWidth",
  right: "ui:rightPaneWidth",
  workspacePanelHidden: "ui:workspacePanelHidden"
};

const readVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const writeVar = (n, v) => document.documentElement.style.setProperty(n, v);
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const pxToNum = px => Number(String(px).replace("px", "")) || 0;
const cssLengthToPx = (value, fallback = 0) => {
  const raw = String(value ?? "").trim();
  if (!raw) return fallback;

  if (raw.endsWith("px")) {
    const n = Number(raw.slice(0, -2));
    return Number.isFinite(n) ? n : fallback;
  }

  if (raw.endsWith("vw")) {
    const n = Number(raw.slice(0, -2));
    return Number.isFinite(n) ? (window.innerWidth * n) / 100 : fallback;
  }

  if (raw.endsWith("%")) {
    const n = Number(raw.slice(0, -1));
    return Number.isFinite(n) ? (window.innerWidth * n) / 100 : fallback;
  }

  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};

function debounce(fn, wait = 120) {
  let t = null;
  return (...args) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => { t = null; fn(...args); }, wait);
  };
}

function persistWidth(side, px) {
  localStorage.setItem(side === "left" ? STORAGE.left : STORAGE.right, String(px));
}
function restoreWidth(side) {
  const key = side === "left" ? STORAGE.left : STORAGE.right;
  const v = localStorage.getItem(key);
  return v ? Number(v) : null;
}

/* ---- Helpers ---- */
function isMobile() {
  return window.innerWidth <= 768;
}

/* ---- Workspace panel toggle (default visible) ---- */
export function getWorkspacePanelHidden() {
  const v = localStorage.getItem(STORAGE.workspacePanelHidden);
  return v === "true";
}

export function setWorkspacePanelHidden(hidden) {
  document.body.classList.toggle("workspace-hidden-user", hidden);
  const btn = document.getElementById("toggle-workspace-panel");
  if (btn) {
    if (!btn.classList.contains("codicon")) btn.classList.add("codicon");
    btn.classList.remove("codicon-layout-sidebar-right-off", "codicon-layout-sidebar-right");
    btn.classList.add(hidden ? "codicon-layout-sidebar-right-off" : "codicon-layout-sidebar-right");
    btn.title = hidden ? "Show Workspace panel" : "Hide Workspace panel";
    btn.setAttribute("aria-pressed", String(!hidden));
  }
  localStorage.setItem(STORAGE.workspacePanelHidden, String(hidden));
  positionGutters();
  relayoutEditorSoon();
  logit.info('LAYOUT', `Workspace panel ${hidden ? "hidden" : "shown"}`);
}

export function toggleWorkspacePanel() {
  const hidden = getWorkspacePanelHidden();
  setWorkspacePanelHidden(!hidden);
}

/* ---- Align gutters ---- */
function positionGutters() {
  const grid = document.getElementById("app");
  const leftEl = document.getElementById("sidebar");
  const rightEl = document.getElementById("right");

  // "viewport-main" is viewport.html's own layout (a file opened in a new
  // tab/window); "main" is the main app's.
  const mainEl = document.getElementById("main") || document.getElementById("viewport-main");

  const gLeft = document.querySelector(".gutter-left");
  const gRight = document.querySelector(".gutter-right");
  if (!grid || !mainEl || !gLeft) return;

  const gridRect = grid.getBoundingClientRect();
  const mainRect = mainEl.getBoundingClientRect();
  const hit = pxToNum(readVar("--gutter-hit")) || 8;

  const top = mainRect.top - gridRect.top;
  const height = mainRect.height;

  gLeft.style.top = `${top}px`;
  gLeft.style.height = `${height}px`;

  if (leftEl) {
    const leftRect = leftEl.getBoundingClientRect();
    const leftSeamX = leftRect.right - gridRect.left;
    gLeft.style.left = `calc(${leftSeamX}px - ${hit / 2}px)`;
  } else {
    gLeft.style.display = "none";
  }

  if (gRight) {
    const workspacePanelHidden = document.body.classList.contains("workspace-hidden-user");
    if (workspacePanelHidden || !rightEl) {
      gRight.style.display = "none";
    } else {
      gRight.style.display = "block";
      const rightRect = rightEl.getBoundingClientRect();
      const rightSeamX = gridRect.right - rightRect.left;
      gRight.style.top = `${top}px`;
      gRight.style.height = `${height}px`;
      gRight.style.right = `calc(${rightSeamX}px - ${hit / 2}px)`;
    }
  }
}

/* ---- Monaco relayout ---- */
function relayoutEditorSoon() {
  const ed = getEditor && getEditor();
  if (!ed) return;
  requestAnimationFrame(() => {
    // Force the editor container to match #main's content area so it can't
    // overlap the side panels.
    try {
      try {
        const mainEl = document.getElementById("main") || document.getElementById("viewport-main");
        const editorEl = document.getElementById("editor");
        if (mainEl && editorEl) {
          const mainRect = mainEl.getBoundingClientRect();
          editorEl.style.width = `${Math.max(0, Math.floor(mainRect.width))}px`;
          editorEl.style.height = `${Math.max(0, Math.floor(mainRect.height))}px`;
          ed.layout({ width: Math.max(0, Math.floor(mainRect.width)), height: Math.max(0, Math.floor(mainRect.height)) });
        } else {
          ed.layout();
        }
      } catch (e) { ed.layout(); }
    } catch (e) { logit.warn('LAYOUT', `Monaco layout failed: ${e?.message || e}`); }
  });

  const app = document.getElementById("app");
  if (app) {
    // One-shot: relayout once more after the browser settles from whatever
    // triggered this call (e.g. a panel toggle), then stop observing --
    // this isn't a persistent resize listener, requestAnimationFrame above
    // already covers ongoing resizes.
    const ro = new ResizeObserver(() => {
      try {
        try {
          const mainEl = document.getElementById("main") || document.getElementById("viewport-main");
          const editorEl = document.getElementById("editor");
          if (mainEl && editorEl) {
            const mainRect = mainEl.getBoundingClientRect();
            editorEl.style.width = `${Math.max(0, Math.floor(mainRect.width))}px`;
            editorEl.style.height = `${Math.max(0, Math.floor(mainRect.height))}px`;
            ed.layout({ width: Math.max(0, Math.floor(mainRect.width)), height: Math.max(0, Math.floor(mainRect.height)) });
          } else {
            ed.layout();
          }
        } catch (e) { ed.layout(); }
      } catch (e) {
        logit.warn('LAYOUT', `Monaco relayout failed in ResizeObserver: ${e?.message || e}`);
      }
      ro.disconnect();
    });
    ro.observe(app);
  }
}

/* ---- Drag-to-resize ---- */
function setupGutter(gutterEl, side) {
  if (!gutterEl) return;
  const isLeft = side === "left";

  const minPx = () => cssLengthToPx(readVar(isLeft ? "--min-left" : "--min-right"), isLeft ? 160 : 180);
  const maxPx = () => cssLengthToPx(readVar(isLeft ? "--max-left" : "--max-right"), isLeft ? 600 : Math.floor(window.innerWidth / 2));

  let dragging = false;
  let raf = 0;

  const moveTo = (clientX) => {
    const grid = document.getElementById("app").getBoundingClientRect();
    let px = isLeft ? (clientX - grid.left) : (grid.right - clientX);
    px = clamp(px, minPx(), maxPx());
    writeVar(isLeft ? "--left-pane" : "--right-pane", `${px}px`);
    positionGutters();
    relayoutEditorSoon();
  };

  const onPointerMove = (e) => {
    if (!dragging) return;
    if (raf) return;
    const x = e.clientX;
    raf = requestAnimationFrame(() => { raf = 0; moveTo(x); });
  };

  const onPointerDown = (e) => {
    e.preventDefault();
    dragging = true;
    gutterEl.classList.add("is-dragging");
    gutterEl.setPointerCapture?.(e.pointerId);
  };

  const onPointerUp = () => {
    if (!dragging) return;
    dragging = false;
    gutterEl.classList.remove("is-dragging");
    const finalPx = pxToNum(readVar(isLeft ? "--left-pane" : "--right-pane"));
    persistWidth(side, finalPx);
    relayoutEditorSoon();
  };

  gutterEl.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerup", onPointerUp);

  gutterEl.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 40 : 10;
    let curr = pxToNum(readVar(isLeft ? "--left-pane" : "--right-pane"));
    if (e.key === "ArrowLeft") curr += isLeft ? -step : step;
    if (e.key === "ArrowRight") curr += isLeft ? step : -step;
    curr = clamp(curr, minPx(), maxPx());
    writeVar(isLeft ? "--left-pane" : "--right-pane", `${curr}px`);
    persistWidth(side, curr);
    positionGutters();
    relayoutEditorSoon();
  });

  gutterEl.addEventListener("dblclick", () => {
    const reset = isLeft ? 240 : 280;
    const next = clamp(reset, minPx(), maxPx());
    writeVar(isLeft ? "--left-pane" : "--right-pane", `${next}px`);
    persistWidth(side, next);
    positionGutters();
    relayoutEditorSoon();
  });
}

/* ---- Init ---- */
function applyInitialWidths() {
  if (isMobile() || document.body.classList.contains('viewport-app')) {
    logit.info('LAYOUT', "Mobile or viewport detected: skipping persisted pane widths.");
    return;
  }
  const l = restoreWidth("left");
  const r = restoreWidth("right");

  if (Number.isFinite(l)) {
    const leftMin = cssLengthToPx(readVar("--min-left"), 160);
    const leftMax = cssLengthToPx(readVar("--max-left"), 600);
    writeVar("--left-pane", `${clamp(l, leftMin, leftMax)}px`);
  }

  const workspacePanelHidden = getWorkspacePanelHidden();
  if (!workspacePanelHidden && Number.isFinite(r)) {
    const rightMin = cssLengthToPx(readVar("--min-right"), 180);
    const rightMax = cssLengthToPx(readVar("--max-right"), Math.floor(window.innerWidth / 2));
    writeVar("--right-pane", `${clamp(r, rightMin, rightMax)}px`);
  } else {
    logit.info('LAYOUT', "Workspace panel hidden: ignoring persisted right pane width.");
  }
}

function init() {
  try {
    // Wait for stylesheets to load before calculating layout (prevents "Layout forced" warning)
    const waitForStylesheets = () => {
      // Check if all stylesheets are loaded
      const allLoaded = Array.from(document.styleSheets).every(sheet => {
        try {
          return sheet.cssRules !== null;
        } catch (e) {
          // CORS stylesheet, assume loaded
          return true;
        }
      });

      if (allLoaded) {
        doLayout();
      } else {
        // Stylesheet still loading, check again soon
        requestAnimationFrame(waitForStylesheets);
      }
    };

    waitForStylesheets();
  } catch (err) {
    logit.error('LAYOUT', `Layout init failed: ${err?.message || err}`);
  }
}

function doLayout() {
  try {
    applyInitialWidths();
    // Do not apply persisted panel visibility when in viewport; viewport manages its own state
    if (!document.body.classList.contains('viewport-app')) setWorkspacePanelHidden(getWorkspacePanelHidden());

    positionGutters();

    setupGutter(document.querySelector(".gutter-left"), "left");
    setupGutter(document.querySelector(".gutter-right"), "right");

    const ro = new ResizeObserver(positionGutters);
    ro.observe(document.getElementById("app"));
    // Debounced resize: update gutters and force Monaco relayout on window resize
    const onWindowResize = debounce(() => { positionGutters(); relayoutEditorSoon(); }, 120);
    window.addEventListener("resize", onWindowResize);

    const btn = document.getElementById("toggle-workspace-panel");
    if (btn && !document.body.classList.contains('viewport-app')) {
      // Sync initial icon/state from persisted value so UI matches immediately
      try {
        const hidden = getWorkspacePanelHidden();
        if (!btn.classList.contains("codicon")) btn.classList.add("codicon");
        btn.classList.remove("codicon-layout-sidebar-right-off", "codicon-layout-sidebar-right");
        btn.classList.add(hidden ? "codicon-layout-sidebar-right-off" : "codicon-layout-sidebar-right");
        btn.title = hidden ? "Show Workspace panel" : "Hide Workspace panel";
        btn.setAttribute("aria-pressed", String(!hidden));
      } catch (e) { }
      btn.addEventListener("click", () => {
        const hidden = document.body.classList.contains("workspace-hidden-user");
        setWorkspacePanelHidden(!hidden);
      });
    }

    requestAnimationFrame(relayoutEditorSoon);

    logit.info('LAYOUT', "Grid layout ready (resizable side panels + workspace toggle).");
  } catch (err) {
    logit.error('LAYOUT', `Layout init failed: ${err?.message || err}`);
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
