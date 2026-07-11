// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : xref-toast.js
// Description : Cursor-anchored toast notifications for XREF actions. Fires
//               the global status-bar toast, then a second, lightweight
//               toast anchored at the current Monaco cursor position, so the
//               user never has to look away from the code to see the result.
// -----------------------------------------------------------------------------

import { logit, toast } from "../lib/status.js";

const OFFSET_PX = 8;

let _editor = null;
let _hideTimer = null;

export function initXrefToast(editorInstance) {
  _editor = editorInstance;
  logit.debug('XREF-T', 'Editor reference registered for cursor-anchored toast');
}

export function xrefToast(msg, type = 'info', timeout = 3000) {
  toast(msg, type, timeout);

  if (!_editor) return;

  const el = document.getElementById('xref-toast');
  if (!el) return;

  const cursorPos = _getCursorViewportPos();

  el.className = '';
  el.textContent = String(msg || '');
  el.classList.add(type);

  // If cursorPos is unavailable (editor not ready / no open file), the
  // element stays at its CSS default coordinates — still visible as a
  // fallback.
  if (cursorPos) {
    _positionNearCursor(el, cursorPos);
  }

  // Force a reflow so the CSS transition fires even when re-showing rapidly
  // (toggling the class on an already-"show"n element wouldn't retrigger it).
  void el.offsetWidth;
  el.classList.add('show');

  clearTimeout(_hideTimer);
  _hideTimer = setTimeout(() => {
    el.classList.remove('show', 'info', 'warn', 'error');
  }, timeout);

  logit.debug('XREF-T', `xrefToast [${type}] @ ${cursorPos ? `(${Math.round(cursorPos.x)},${Math.round(cursorPos.y)})` : 'no-cursor'}: ${msg}`);
}

// Monaco's getScrolledVisiblePosition() accounts for scroll offset; returns
// null if the cursor is currently scrolled out of view.
function _getCursorViewportPos() {
  if (!_editor) return null;
  try {
    const pos = _editor.getPosition();
    if (!pos) return null;

    const scrolled = _editor.getScrolledVisiblePosition(pos);
    if (!scrolled) return null;

    const domNode = _editor.getDomNode();
    if (!domNode) return null;

    const rect = domNode.getBoundingClientRect();
    return {
      x: rect.left + (scrolled.left || 0),
      y: rect.top + (scrolled.top || 0),
      lineHeight: scrolled.height || 20
    };
  } catch {
    return null;
  }
}

// Prefers above the cursor line; falls back to below when there isn't
// enough room above. Clamps both axes to keep the element fully inside the
// viewport.
function _positionNearCursor(el, cursorPos) {
  const vpW = window.innerWidth;
  const vpH = window.innerHeight;

  // Measure off-screen (visibility:hidden, still in layout) rather than
  // guessing dimensions, since the toast's content length varies.
  const prevViz = el.style.visibility;
  const prevDis = el.style.display;
  el.style.visibility = 'hidden';
  el.style.display = 'block';
  const elW = el.offsetWidth || 260;
  const elH = el.offsetHeight || 28;
  el.style.visibility = prevViz;
  el.style.display = prevDis;

  let top;
  const spaceAbove = cursorPos.y - OFFSET_PX;
  if (spaceAbove >= elH) {
    top = cursorPos.y - elH - OFFSET_PX;
  } else {
    top = cursorPos.y + cursorPos.lineHeight + OFFSET_PX;
  }

  let left = cursorPos.x;
  left = Math.max(OFFSET_PX, Math.min(left, vpW - elW - OFFSET_PX));
  top = Math.max(OFFSET_PX, Math.min(top, vpH - elH - OFFSET_PX));

  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}
