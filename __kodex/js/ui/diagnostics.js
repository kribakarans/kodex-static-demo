// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : diagnostics.js
// Description : Diagnostics Panel — the statusbar's live indexing-health
//               indicator (docs/ARCHITECTURE.md's Diagnostics Panel
//               component). Surfaces indexing state (idle/indexing/error),
//               reindex progress, and connection health (live push vs.
//               polling fallback) — never compiler diagnostics, which is out
//               of scope for a read-only navigation tool.
// -----------------------------------------------------------------------------

import { connectEvents, getIndexStatus, getCapabilities } from "../api/api.js";
import { logit } from "../lib/status.js";

const ICONS = {
  connected: "codicon-check",
  polling: "codicon-sync",
  disconnected: "codicon-debug-disconnect",
  static: "codicon-file",
  indexing: "codicon-sync codicon-modifier-spin",
  error: "codicon-error",
  xrefUnavailable: "codicon-circle-slash",
};

// Real, named stages of the full-index pipeline (kodex/indexer/pipeline.py's
// on_phase callback) -- deliberately no percentage alongside these: unlike
// an incremental batch's real processed/total, the full pipeline has no
// honest "N of M" total until well into the pass, so this shows what stage
// is running rather than a fabricated number.
const PHASE_LABELS = {
  scanning: "Scanning files",
  deduplicating: "Deduplicating symbols",
  cross_referencing: "Cross-referencing",
  resolving_files: "Resolving files",
  finalizing: "Finalizing",
};

let els = null;

function ensureDom() {
  if (els) return els;
  const vendor = document.getElementById("vendor");
  if (!vendor) return null;

  const el = document.createElement("span");
  el.id = "diagnostics-indicator";
  el.className = "diagnostics-indicator";
  el.setAttribute("role", "status");
  el.innerHTML = `<span class="codicon"></span><span class="diagnostics-text"></span>`;
  vendor.appendChild(el);

  els = { root: el, icon: el.querySelector(".codicon"), text: el.querySelector(".diagnostics-text") };
  return els;
}

function render({ label, icon, title, isError }) {
  const dom = ensureDom();
  if (!dom) return;
  dom.icon.className = `codicon ${icon}`;
  dom.text.textContent = label;
  dom.root.title = title;
  dom.root.classList.toggle("diagnostics-error", Boolean(isError));
}

/**
 * Start the Diagnostics Panel: fetches the current /api/v1/index/status once
 * to paint an accurate initial state (rather than assuming "idle"), then
 * subscribes to live push via api.js's connectEvents for everything after —
 * reindex-start/-progress/-done update the indexing label, error surfaces
 * the last indexing failure, and connection state (connected/polling/
 * disconnected) is reflected via the icon so a dropped WebSocket is visible,
 * not silent.
 *
 * @return {{close: () => void}} mirrors connectEvents' handle for teardown.
 */
export function initDiagnostics() {
  let connectionState = "connected";
  let indexState = "idle";
  let progress = null;
  let phase = null;
  // XREF availability is a one-shot snapshot from /api/v1/capabilities,
  // fetched once below and never refreshed: the two
  // reasons this branch actually renders ("disabled"/"tools_missing") are
  // fixed for the lifetime of the process (set once at kodex-serve
  // startup, never re-evaluated), and the other two reasons
  // ("indexing"/"error") are deliberately excluded from this branch below
  // since they're already fully covered live by the indexState branches
  // above via the WebSocket -- there's no transition this snapshot needs
  // to observe on its own.
  let xref = { available: true, reason: "ready", detail: null };

  function indexingLabel() {
    // phase (full reindex: initial startup index or a manual rebuild) and
    // progress (incremental batch) are never both meaningful at once --
    // kodex/watch/state.py's mark_indexing()/set_phase() enforce this
    // server-side, so it's never necessary to reconcile them here, only to
    // pick whichever one is actually populated.
    if (phase) {
      const label = PHASE_LABELS[phase] || phase;
      return `Indexing… ${label}`;
    }
    if (progress && progress.total > 0) {
      return `Indexing ${progress.processed}/${progress.total}…`;
    }
    return "Indexing…";
  }

  function repaint() {
    if (indexState === "error") {
      render({ label: "Index error", icon: ICONS.error, title: "Indexing failed — see logs", isError: true });
      return;
    }
    if (indexState === "indexing") {
      render({ label: indexingLabel(), icon: ICONS.indexing, title: "Reindex in progress" });
      return;
    }
    // Checked after error/indexing (those are more urgent/transient, and
    // already reflect live IndexState) but before the connection-state
    // and default branches -- a persistent, session-long condition
    // (explicit --no-xref, or ctags/gtags/global missing from PATH)
    // deserves a stable indicator of its own rather than silently
    // reporting "Index OK" for a server that will never build one.
    // Deliberately excludes "indexing"/"error" reasons here: those are
    // the exact same underlying signal the branches above already show
    // live, so showing them again from this static snapshot would just
    // be a stale duplicate.
    if (!xref.available && (xref.reason === "disabled" || xref.reason === "tools_missing")) {
      render({
        label: "XREF unavailable",
        icon: ICONS.xrefUnavailable,
        title: `XREF unavailable — ${xref.detail || xref.reason}`,
        isError: false,
      });
      return;
    }
    if (connectionState === "polling") {
      render({ label: "Index OK", icon: ICONS.polling, title: "Live push unavailable — polling for updates" });
      return;
    }
    // Distinct from "disconnected": a kodex-static export has no backend
    // to reconnect to at all -- this is the expected, permanent steady
    // state, not a dropped connection, so it must never render the same
    // "Reconnecting…" indicator a genuine live-mode disconnect does (see
    // api.js's connectEvents() STATIC branch, which reports this state
    // exactly once and never "disconnected").
    if (connectionState === "static") {
      render({ label: "Static XREF", icon: ICONS.static, title: "Pre-generated snapshot — no live index or push updates" });
      return;
    }
    if (connectionState === "disconnected") {
      render({ label: "Reconnecting…", icon: ICONS.disconnected, title: "Lost connection to kodex-serve" });
      return;
    }
    render({ label: "Index OK", icon: ICONS.connected, title: "Index up to date" });
  }

  getIndexStatus()
    .then((status) => {
      indexState = status.state;
      progress = status.progress || null;
      phase = status.phase || null;
      repaint();
    })
    .catch((e) => logit.warn("DIAG", `Initial index status fetch failed: ${e?.message || e}`))
    .finally(repaint);

  getCapabilities()
    .then((caps) => {
      // Deliberately never flips xref to "unavailable" on a fetch
      // failure -- a transient network hiccup fetching this one-shot
      // signal must never falsely claim XREF is broken.
      if (caps.xref) xref = caps.xref;
      repaint();
    })
    .catch((e) => logit.warn("DIAG", `Capabilities fetch failed: ${e?.message || e}`));

  const handle = connectEvents({
    onConnectionChange(state) {
      connectionState = state;
      repaint();
    },
    onEvent(event) {
      switch (event.type) {
        case "reindex-start":
          indexState = "indexing";
          progress = { processed: 0, total: event.files ? event.files.length : 0 };
          phase = null;
          break;
        case "reindex-progress":
          indexState = "indexing";
          progress = { processed: event.processed, total: event.total };
          break;
        case "reindex-phase":
          indexState = "indexing";
          phase = event.phase;
          break;
        case "reindex-done":
          indexState = "idle";
          progress = null;
          phase = null;
          break;
        case "error":
          indexState = "error";
          phase = null;
          logit.error("DIAG", event.message || "Indexing error");
          break;
        default:
          return; // unrecognized event types are additive/ignorable (docs/API.md)
      }
      repaint();
    },
  });

  repaint();
  return handle;
}
