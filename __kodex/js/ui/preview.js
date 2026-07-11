// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : preview.js
// Description : Preview mode toggling and content render orchestration.
//               Templates are static files fetched from {ASSET_BASE}templates/
//               (served alongside the rest of webui/, not Jinja-rendered --
//               the {{VAR}} substitution here is this module's own,
//               client-side). ASSET_BASE matches index.html/editor.js's own
//               kodex-serve="/" vs kodex-static="__kodex/" split (see
//               static_export.py), since kodex-static copies templates/
//               under __kodex/ rather than serving it at the site root.
// -----------------------------------------------------------------------------
import { escapeHtml, toB64Unicode, xFetch } from "../lib/utils.js";
import { statusCenter, toast } from "../lib/status.js";
import { getActiveTab } from "../editor/editor.js";
import { rawFileUrl, getFileArrayBuffer } from "../api/api.js";

let previewOn = false;
const __tplCache = new Map();

const ASSET_BASE = (typeof window !== "undefined" && window.KODEX_STATIC === true) ? "__kodex/" : "/";

function injectKeymapBridge(html) {
  const bridge = `\n<script>(function(){\n  window.addEventListener('keydown', function(e){\n    if (!e || !e.altKey) return;\n    try {\n      parent.postMessage({\n        type: 'kodex-keydown',\n        key: e.key || '',\n        ctrlKey: !!e.ctrlKey,\n        altKey: !!e.altKey,\n        shiftKey: !!e.shiftKey,\n        metaKey: !!e.metaKey\n      }, '*');\n    } catch (_) {}\n  }, true);\n})();<\/script>`;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, bridge + "\n</body>");
  if (/<\/html>/i.test(html)) return html.replace(/<\/html>/i, bridge + "\n</html>");
  return html + bridge;
}

export function getPreviewOn() { return previewOn; }
export function setPreviewOn(v) { previewOn = !!v; applyPreviewVisibility(); }

export function togglePreview() {
  const on = !getPreviewOn();
  setPreviewOn(on);
  applyPreviewVisibility();
  if (on) {
    renderPreview().catch(() => { });
  }
}

export function canPreviewName(fileName) {
  if (!fileName) return false;
  const n = fileName.toLowerCase();
  return n.endsWith('.md') || n.endsWith('.markdown') || n.endsWith('.html') || n.endsWith('.htm');
}
export function canPreviewBinaryName(fileName) {
  if (!fileName) return false;
  const n = fileName.toLowerCase();
  return /\.(png|jpe?g|gif|webp|svg|mp3|ogg|wav|mp4|webm|ogv|pdf|docx|xlsx|xls|csv|pptx)$/.test(n);
}

export function applyPreviewVisibility() {
  const editorEl = document.getElementById('editor');
  const previewEl = document.getElementById('preview');
  const btn = document.getElementById('editor-preview');
  if (!editorEl || !previewEl) return;
  if (previewOn) {
    editorEl.style.display = 'none';
    previewEl.classList.add('show');
  } else {
    previewEl.classList.remove('show');
    editorEl.style.display = 'block';
  }
  if (btn) {
    btn.classList.toggle('active', previewOn);
    btn.setAttribute('aria-pressed', previewOn ? 'true' : 'false');
    btn.title = previewOn ? 'Preview ON (click to hide)' : 'Preview OFF (click to show)';
  }
}

export function updatePreviewButtonVisibility() {
  const btn = document.getElementById('editor-preview');
  const tab = getActiveTab();
  let ok = false;
  if (tab) ok = canPreviewName(tab.name) || canPreviewBinaryName(tab.name);
  if (!btn) return;
  btn.style.display = ok ? 'inline-flex' : 'none';
  if (!ok && previewOn) previewOn = false;
  applyPreviewVisibility();
}

export async function loadTemplate(name, vars = {}) {
  const url = ASSET_BASE + "templates/" + name;
  let text = __tplCache.get(url);
  if (!text) {
    const res = await xFetch(url);
    if (!res.ok) throw new Error("Failed to load template: " + url);
    text = await res.text();
    __tplCache.set(url, text);
  }
  let out = text;
  const allVars = { ASSET_BASE, ...vars };
  for (const [k, v] of Object.entries(allVars)) {
    const re = new RegExp("\\{\\{" + k + "\\}\\}", "g");
    out = out.replace(re, String(v));
  }
  return out;
}

export function giveUpPreview(msg) {
  previewOn = false;
  applyPreviewVisibility();
  if (msg) statusCenter(msg);
  toast("Preview failed — back to editor", "error");
}

export async function renderPreview() {
  const tab = getActiveTab();
  if (!tab) return;
  const frame = document.getElementById('preview-frame');
  if (!frame) return;
  const name = (tab.name || '').toLowerCase();
  const path = tab.path;

  if (name.endsWith('.md') || name.endsWith('.markdown')) {
    const b64 = toB64Unicode(tab.content || "");
    try {
      const html = await loadTemplate("preview_md.html", { TITLE: escapeHtml(tab.name || "Markdown"), CONTENT_B64: b64 });
      frame.srcdoc = injectKeymapBridge(html);
    } catch (e) { giveUpPreview("Markdown preview template missing or failed to load"); }
    return;
  }
  if (name.endsWith('.html') || name.endsWith('.htm')) { frame.srcdoc = injectKeymapBridge(tab.content || ''); return; }
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(name)) {
    try {
      const html = await loadTemplate("preview_img.html", { TITLE: escapeHtml(tab.name), SRC: encodeURI(rawFileUrl(path)), ALT: escapeHtml(tab.name) });
      frame.srcdoc = injectKeymapBridge(html);
    } catch (e) { giveUpPreview("Image preview template missing or failed to load"); }
    return;
  }
  if (/\.(mp3|ogg|wav)$/.test(name)) {
    try {
      const html = await loadTemplate("preview_audio.html", { TITLE: escapeHtml(tab.name), SRC: encodeURI(rawFileUrl(path)), NAME: escapeHtml(tab.name) });
      frame.srcdoc = injectKeymapBridge(html);
    } catch (e) { giveUpPreview("Audio preview template missing or failed to load"); }
    return;
  }
  if (/\.(mp4|webm|ogv)$/.test(name)) {
    try {
      const html = await loadTemplate("preview_video.html", { TITLE: escapeHtml(tab.name), SRC: encodeURI(rawFileUrl(path)) });
      frame.srcdoc = injectKeymapBridge(html);
    } catch (e) { giveUpPreview("Video preview template missing or failed to load"); }
    return;
  }
  if (/\.pdf$/.test(name)) { frame.removeAttribute('srcdoc'); frame.setAttribute('src', encodeURI(rawFileUrl(path))); return; }
  if (/\.docx$/.test(name)) {
    try {
      const buf = await getFileArrayBuffer(path);
      if (window.mammoth) {
        const result = await window.mammoth.convertToHtml({ arrayBuffer: buf });
        const html = await loadTemplate("preview_docx.html", { TITLE: escapeHtml(tab.name), BODY_HTML: result.value || "<p>(Empty)</p>" });
        frame.srcdoc = injectKeymapBridge(html);
      } else {
        const html = await loadTemplate("preview_fallback.html", { TITLE: "DOCX preview not available", MESSAGE: "Include <b>Mammoth.js</b> to enable DOCX preview.", FILE: escapeHtml(path) });
        frame.srcdoc = injectKeymapBridge(html);
      }
    } catch {
      const html = await loadTemplate("preview_fallback.html", { TITLE: "Failed to load DOCX", MESSAGE: "An error occurred while loading the document.", FILE: escapeHtml(path) });
      frame.srcdoc = injectKeymapBridge(html);
    }
    return;
  }
  if (/\.(xlsx|xls|csv)$/.test(name)) {
    try {
      const buf = await getFileArrayBuffer(path);
      if (window.XLSX) {
        const wb = XLSX.read(buf, { type: 'array' });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const tableHtml = XLSX.utils.sheet_to_html(sheet, { header: "<h3>" + escapeHtml(tab.name) + "</h3>" });
        const html = await loadTemplate("preview_xlsx.html", { TITLE: escapeHtml(tab.name), TABLE_HTML: tableHtml });
        frame.srcdoc = injectKeymapBridge(html);
      } else {
        const html = await loadTemplate("preview_fallback.html", { TITLE: "Spreadsheet preview not available", MESSAGE: "Include <b>SheetJS</b> to enable spreadsheet preview.", FILE: escapeHtml(path) });
        frame.srcdoc = injectKeymapBridge(html);
      }
    } catch {
      const html = await loadTemplate("preview_fallback.html", { TITLE: "Failed to load spreadsheet", MESSAGE: "An error occurred while loading the file.", FILE: escapeHtml(path) });
      frame.srcdoc = injectKeymapBridge(html);
    }
    return;
  }
  if (/\.pptx$/.test(name)) {
    try {
      const html = await loadTemplate("preview_pptx.html", { TITLE: escapeHtml(tab.name), FILE: escapeHtml(path) });
      frame.srcdoc = injectKeymapBridge(html);
    } catch (e) { giveUpPreview("PPTX preview template missing or failed to load"); }
    return;
  }
  try {
    frame.srcdoc = injectKeymapBridge(await loadTemplate("preview_fallback.html", { TITLE: "Preview not supported", MESSAGE: "This file type is not supported for preview.", FILE: escapeHtml(tab.name) }));
  } catch (e) { giveUpPreview("Preview template missing or failed to load"); }
}

// external message handler for markdown preview failure
window.addEventListener("message", (e) => {
  try { if (e && e.data && e.data.type === "kodex-md-failed") giveUpPreview("Preview error in Markdown iframe"); } catch { }
});
