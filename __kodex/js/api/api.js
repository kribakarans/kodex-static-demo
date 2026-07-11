// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : api.js
// Description : The sole gatekeeper between the frontend and the backend
//               API. Every other frontend module calls these exported
//               functions — never fetch() directly against /api/v1/*.
// -----------------------------------------------------------------------------

import { xFetch, escapeRegExp, limitConcurrency } from "../lib/utils.js";
import { logit } from "../lib/status.js";

const BASE = "/api/v1";

// kodex-static's rendered index.html sets this before any module script
// runs (see webui/templates/index.html); absent/false for kodex-serve.
// Every position-based getter and searchText() below check it to switch
// from live /api/v1/... HTTP calls to reading the pre-generated
// __kodex/xref/*.json this same engine produced at generation time
// (kodex/indexer/static_export.py) -- same data, same resolution
// functions, just computed once instead of per-request.
const STATIC = typeof window !== "undefined" && window.KODEX_STATIC === true;

// Functions with no static-export equivalent (call/type hierarchy, live
// push) throw this instead of attempting a request that could never
// succeed -- callers check isStaticUnavailableError() the same way they
// already check isNotReadyError() for a 503.
export class StaticUnavailableError extends Error {
  constructor(feature) {
    super(`${feature} is unavailable in a static export`);
    this.name = "StaticUnavailableError";
    this.feature = feature;
  }
}

export function isStaticUnavailableError(e) {
  return e instanceof StaticUnavailableError;
}

let _staticJsonCache = {};

async function loadStaticJson(path) {
  if (!(path in _staticJsonCache)) {
    _staticJsonCache[path] = xFetch(path).then((r) => r.json());
  }
  return _staticJsonCache[path];
}

// Must exceed search.py's own backend-side ripgrep timeout (30s) with
// headroom, or the client could abort before the backend's own controlled
// timeout has a chance to return a clean response.
const REQUEST_TIMEOUT_MS = 45000;

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details || {};
  }
}

// Server up, initial index not finished yet (kodex/server/db.py's
// require_index_ready()) -- distinct from a 404 (this symbol doesn't
// exist) or a genuine failure, so callers can show "still indexing" rather
// than a generic error. Rare and short-lived in practice (the Diagnostics
// Panel already shows indexing progress the whole time this is possible).
export function isNotReadyError(e) {
  return e instanceof ApiError && e.status === 503;
}

async function request(path, { method = "GET", params, body } = {}) {
  let url = BASE + path;
  if (params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") qs.set(k, v);
    }
    const s = qs.toString();
    if (s) url += `?${s}`;
  }

  // A hung backend request (TCP connected, server never responds) must
  // not leave the caller's await pending forever with no user-visible
  // "stuck" state -- AbortController gives request() a bounded upper
  // wait, distinct from a genuine network failure below.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let resp;
  try {
    resp = await xFetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (e) {
    if (e?.name === "AbortError") {
      throw new ApiError(0, "TIMEOUT", "Request timed out");
    }
    throw new ApiError(0, "NETWORK_ERROR", e?.message || "Network request failed");
  } finally {
    clearTimeout(timer);
  }

  if (!resp.ok) {
    let payload = null;
    try { payload = await resp.json(); } catch { /* not JSON */ }
    const err = payload?.error || {};
    throw new ApiError(resp.status, err.code || "UNKNOWN_ERROR", err.message || resp.statusText, err.details);
  }

  const contentType = resp.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      return await resp.json();
    } catch {
      // A 200 with a truncated/malformed JSON body must still funnel
      // through the same ApiError abstraction every other failure does --
      // otherwise a raw SyntaxError escapes and defeats every downstream
      // `instanceof ApiError`/isNotReadyError() check, the same way the
      // error-body parse just above already guards against this on the
      // failure path.
      throw new ApiError(resp.status, "MALFORMED_RESPONSE", "Server returned an invalid response");
    }
  }
  return resp;
}

// --- Workspace / project / bootstrap ---

export async function getHealth() {
  if (STATIC) return { status: "ok" };
  return request("/health");
}

export async function getCapabilities() {
  if (STATIC) {
    // call/type hierarchy have no static equivalent (see Design section of
    // the kodex-static plan) -- omitted from `supports` so any
    // capability-gated UI (e.g. Alt+H/Alt+Y keybindings) naturally hides
    // those features instead of offering a button that always fails.
    return {
      supports: ["definition", "declaration", "references", "search_symbol", "search_text"],
      xref: { available: true, reason: "static", detail: null },
    };
  }
  return request("/capabilities");
}

export async function getWorkspace() {
  if (STATIC) {
    const meta = await loadStaticJson("__kodex/xref/meta.json");
    return { name: document.title, static: true, generated_at: meta.generated_at };
  }
  return request("/workspace");
}

export async function getProject() {
  if (STATIC) {
    const meta = await loadStaticJson("__kodex/xref/meta.json");
    return { symbol_count: meta.symbol_count, file_count: meta.file_count };
  }
  return request("/project");
}

// --- Filesystem ---

export async function getTree(path = "", depth = 1) {
  if (STATIC) {
    // Static export always has the full tree at generation time (no lazy
    // "collapsed, fetch on expand" -- there's no backend to fetch from
    // later), so path/depth are accepted for call-site compatibility but
    // ignored; the caller gets the whole tree regardless.
    return loadStaticJson("__kodex/tree.json");
  }
  return request("/tree", { params: { path, depth } });
}

// Percent-encodes each path segment while preserving '/' as a real
// separator -- a bare relative fetch(path) (unlike request()'s
// URLSearchParams-encoded query param) treats '#'/'?' as URL
// fragment/query delimiters rather than literal filename characters, so
// a workspace-relative path containing either would silently truncate
// or 404 without this.
function encodePathForFetch(path) {
  return String(path).split("/").map(encodeURIComponent).join("/");
}

export async function getFileContent(path) {
  if (STATIC) {
    // output_root === scan_root for kodex-static (see static.py) --
    // the actual source tree already sits alongside index.html, so the
    // raw file is just a plain relative fetch, no API involved.
    const resp = await xFetch(encodePathForFetch(path));
    return resp.text();
  }
  const resp = await request("/files/raw", { params: { path } });
  return resp.text();
}

export async function getFileArrayBuffer(path) {
  if (STATIC) {
    const resp = await xFetch(encodePathForFetch(path));
    return resp.arrayBuffer();
  }
  const resp = await request("/files/raw", { params: { path } });
  return resp.arrayBuffer();
}

// A plain URL string (not a fetch) for use in <img src>/<source src>/iframe
// src attributes, e.g. Preview's image/audio/video/PDF rendering.
export function rawFileUrl(path) {
  if (STATIC) return path;
  return `${BASE}/files/raw?path=${encodeURIComponent(path)}`;
}

export async function getFileStat(path) {
  if (STATIC) {
    // mtime/language have no static source (mtime wasn't captured at
    // generation time; language would need a second SYMBOLS lookup this
    // path doesn't otherwise need) -- degrade to null exactly like the
    // live endpoint already does when its own DB lookup can't answer,
    // rather than inventing a value.
    const tree = await loadStaticJson("__kodex/tree.json");
    const node = findTreeNode(tree, path);
    return { size: node ? node.size : null, mtime: null, language: null };
  }
  return request("/files/stat", { params: { path } });
}

function findTreeNode(node, path) {
  if (node.path === path) return node;
  for (const child of node.children || []) {
    const found = findTreeNode(child, path);
    if (found) return found;
  }
  return null;
}

// --- Symbols ---
//
// kodex-static's symbols are FNV-1a-hash-sharded into gzip-compressed
// files, fetched and decompressed client-side, and resolved via a direct
// Map lookup keyed by qualified name -- not a precomputed per-position
// lookup table. This format is scoped entirely to kodex-static's own
// export/consumption path; kodex-serve's live engine is untouched and uses
// its own, non-sharded design.
//
// A real, accepted consequence of this scheme: it has no line/position
// dimension at all (shards are keyed purely by qualified name), unlike
// kodex-serve's own position-first resolution (xref.py's
// _resolve_symbol_ids()). getDefinition/getDeclaration/getReferences
// below approximate position-awareness at file granularity only (via a
// per-file shard scan fallback), not exact-line.

let _xrefMetaPromise = null;
let _filesById = null;
const _shardCache = new Map();

// FNV-1a 32-bit -- must match kodex/indexer/static_export.py's own
// implementation exactly, so a symbol's shard assignment here agrees with
// what was computed at generation time.
function fnv1a32(str) {
  const FNV_PRIME = 0x01000193, FNV_OFFSET = 0x811c9dc5;
  let hash = FNV_OFFSET;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return hash >>> 0;
}

function getShardId(qualifiedName, shardCount) {
  return fnv1a32(qualifiedName) % shardCount;
}

// Fetches + caches __kodex/xref/meta.json and __kodex/xref/files.json once.
// files.json is a flat {"f<id>": "path"} map -- shard records reference
// files by that same key.
async function loadXrefMeta() {
  if (!_xrefMetaPromise) {
    _xrefMetaPromise = (async () => {
      const [meta, files] = await Promise.all([
        loadStaticJson("__kodex/xref/meta.json"),
        loadStaticJson("__kodex/xref/files.json"),
      ]);
      _filesById = files;
      return meta;
    })();
  }
  return _xrefMetaPromise;
}

// Fetches, gzip-decompresses (via the browser's native DecompressionStream
// -- no JS gunzip library, no server Content-Encoding trick), and parses
// one shard file, memoized.
async function loadShard(shardId) {
  if (_shardCache.has(shardId)) return _shardCache.get(shardId);

  const promise = (async () => {
    const path = `__kodex/xref/symbols/shard-${String(shardId).padStart(2, "0")}.json.gz`;
    const resp = await xFetch(path);
    const decompressed = resp.body.pipeThrough(new DecompressionStream("gzip"));
    const text = await new Response(decompressed).text();
    return new Map(Object.entries(JSON.parse(text)));
  })();

  _shardCache.set(shardId, promise);
  return promise;
}

// Direct Map.get(qualifiedName) lookup, exact string match -- no regex, no
// scanning. Returns undefined if nothing resolves.
async function getShardRecord(qualifiedName) {
  const meta = await loadXrefMeta();
  const shard = await loadShard(getShardId(qualifiedName, meta.shard_count));
  return shard.get(qualifiedName);
}

function resolveFileRef(ref) {
  return { path: _filesById[ref.file], line: ref.line, column: null };
}

// Scans every shard and collects every record with at least one xdef/xdecl
// entry in `file` -- there is no shortcut for "symbols in this file" since
// shards are keyed by qualified name, not by file. Shards are cached after
// their first load, so repeated calls (e.g. switching between
// already-visited files) don't re-fetch.
async function scanShardsForFile(file) {
  const meta = await loadXrefMeta(); // also populates _filesById
  const shardIds = Array.from({ length: meta.shard_count }, (_, i) => i);
  const shards = await Promise.all(shardIds.map(loadShard));
  const matches = [];
  for (const shard of shards) {
    for (const record of shard.values()) {
      const hasFile = (r) => _filesById[r.file] === file;
      if (record.xdef.some(hasFile) || record.xdecl.some(hasFile)) {
        matches.push(record);
      }
    }
  }
  return matches;
}

// Resolves a (bare-or-qualified) symbol name to its full shard record.
// Tries a direct lookup first (the common case where QUALIFIED_NAME ===
// NAME, e.g. free functions/macros/globals in C-like code); if that
// record doesn't actually belong to the given file, or nothing resolves
// directly, falls back to scanning that file's own symbols for a
// same-named record -- the only position-aware path this scheme supports
// (file-level, not exact-line; see this section's header comment).
async function resolveSymbolRecord(symbol, file) {
  const direct = await getShardRecord(symbol); // also populates _filesById via loadXrefMeta()
  const hasFile = (r) => _filesById[r.file] === file;
  if (direct && (!file || direct.xdef.some(hasFile) || direct.xdecl.some(hasFile))) {
    return direct;
  }
  if (file) {
    const inFile = await scanShardsForFile(file);
    const match = inFile.find((r) => r.xname === symbol);
    if (match) return match;
  }
  return direct || null;
}

function dedupeLocations(locations) {
  const seen = new Set();
  const out = [];
  for (const loc of locations) {
    const key = `${loc.path}:${loc.line}:${loc.column ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(loc);
  }
  return out;
}

export async function getDefinition({ symbol, file, line, column }) {
  if (STATIC) {
    const record = await resolveSymbolRecord(symbol, file);
    const results = dedupeLocations((record?.xdef || []).map(resolveFileRef));
    // Matches the live endpoint: empty results is a 404, not an empty list
    // (docs/API.md) -- callers like editor.js's gotoDefinitionAtCursor()
    // specifically catch ApiError status 404 for "no definition found".
    if (!results.length) throw new ApiError(404, "SYMBOL_NOT_FOUND", `No definition found for '${symbol}'`);
    return { results, count: results.length };
  }
  return request("/symbols/definition", { params: { symbol, file, line, column } });
}

export async function getDeclaration({ symbol, file, line, column }) {
  if (STATIC) {
    const record = await resolveSymbolRecord(symbol, file);
    const results = dedupeLocations((record?.xdecl || []).map(resolveFileRef));
    if (!results.length) throw new ApiError(404, "SYMBOL_NOT_FOUND", `No declaration found for '${symbol}'`);
    return { results, count: results.length };
  }
  return request("/symbols/declaration", { params: { symbol, file, line, column } });
}

export async function getReferences({ symbol, file, line, column, scope = "workspace", limit, offset }) {
  if (STATIC) {
    const record = await resolveSymbolRecord(symbol, file);
    // Unlike definition/declaration: an unresolvable symbol is a 404, but a
    // resolved symbol with genuinely zero references is a normal empty
    // result (docs/API.md) -- record's presence distinguishes the two.
    if (!record) throw new ApiError(404, "SYMBOL_NOT_FOUND", `No such symbol '${symbol}'`);
    let results = dedupeLocations((record.xrefs || []).map(resolveFileRef));
    if (scope === "file" && file) results = results.filter((r) => r.path === file);
    const total = results.length;
    // Nullish (not falsy) checks, and defaults matching the live route's
    // own (kodex/server/routes/symbols.py: limit=50, offset=0).
    const effectiveLimit = limit ?? 50;
    const effectiveOffset = offset ?? 0;
    results = results.slice(effectiveOffset, effectiveOffset + effectiveLimit);
    return { results, total, limit: effectiveLimit, offset: effectiveOffset };
  }
  return request("/symbols/references", { params: { symbol, file, line, column, scope, limit, offset } });
}

export async function getSymbolsForFile(path) {
  if (STATIC) {
    const records = await scanShardsForFile(path);
    const results = [];
    for (const record of records) {
      for (const ref of record.xdef) {
        if (_filesById[ref.file] !== path) continue;
        results.push({
          name: record.xname, line: ref.line, kind: record.xkind,
          scope: record.xscope, scope_kind: record.xscope_kind, is_decl: false,
        });
      }
      for (const ref of record.xdecl) {
        if (_filesById[ref.file] !== path) continue;
        results.push({
          name: record.xname, line: ref.line, kind: record.xkind,
          scope: record.xscope, scope_kind: record.xscope_kind, is_decl: true,
        });
      }
    }
    results.sort((a, b) => a.line - b.line);
    return { results };
  }
  return request("/symbols/file", { params: { path } });
}

// --- Call & Type Hierarchy ---
//
// No static equivalent -- these depend on a live backend and can't be
// precomputed into the static export. Throwing lets callers distinguish
// this from a genuine failure via isStaticUnavailableError(), the same
// pattern isNotReadyError() already establishes for a 503.

export function getCallHierarchyIncoming({ symbol, file, line, limit, offset }) {
  if (STATIC) throw new StaticUnavailableError("Call Hierarchy");
  return request("/symbols/call-hierarchy/incoming", { params: { symbol, file, line, limit, offset } });
}

export function getCallHierarchyOutgoing({ symbol, file, line, limit, offset }) {
  if (STATIC) throw new StaticUnavailableError("Call Hierarchy");
  return request("/symbols/call-hierarchy/outgoing", { params: { symbol, file, line, limit, offset } });
}

export function getTypeHierarchySupertypes({ symbol, file, line }) {
  if (STATIC) throw new StaticUnavailableError("Type Hierarchy");
  return request("/symbols/type-hierarchy/supertypes", { params: { symbol, file, line } });
}

export function getTypeHierarchySubtypes({ symbol, file, line }) {
  if (STATIC) throw new StaticUnavailableError("Type Hierarchy");
  return request("/symbols/type-hierarchy/subtypes", { params: { symbol, file, line } });
}

// "Find Implementations" (docs/LIFECYCLE.md §9) is the same endpoint as
// getTypeHierarchySubtypes -- the backend auto-detects a method symbol and
// returns concrete-override-filtered results instead of plain subtypes
// (kodex/indexer/xref.py's get_type_subtypes()). A thin, separately-named
// wrapper rather than making every subtypes call site guess its intent.
export function getImplementations({ symbol, file, line }) {
  return getTypeHierarchySubtypes({ symbol, file, line });
}

// --- Search ---

// kodex-static has no server-side ripgrep to call, so searchText() below
// fetches each file's raw text lazily per search and scans it with a
// plain JS RegExp, concurrency-limited. grep.js itself needs no special
// handling: it already only calls searchText() from this module
// regardless of backend.

function collectAllFiles(node, acc = []) {
  if (node.type === "file") acc.push(node);
  for (const child of node.children || []) collectAllFiles(child, acc);
  return acc;
}

// Binary/generated file extensions grep never has anything useful to find
// in -- a denylist, not an allowlist, deliberately: an allowlist of "known
// text extensions" (the prior approach) always drifts out of sync with
// lib/lang.js's own extension map, and worse, silently skips genuinely
// searchable extensionless/dotfile-named source (Dockerfile, .gitignore,
// etc.) that no allowlist enumerated. Mirrors kodex/constants.py's own
// EXCLUDED_FILE_PATTERNS in spirit (skip binary/build-artifact bytes), not
// its exact list (that one also excludes ctags-irrelevant text like .md,
// which grep should still search).
const _BINARY_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "bmp", "ico", "webp", "svg",
  "woff", "woff2", "ttf", "eot", "otf",
  "zip", "tar", "gz", "bz2", "xz", "7z", "rar",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  "o", "so", "dll", "dylib", "exe", "class", "jar", "war", "pyc", "pyo", "pyd",
  "mp3", "mp4", "wav", "ogg", "webm", "mov", "avi",
  "db", "sqlite", "sqlite3",
]);

function isSearchableFile(name) {
  const ext = name.split(".").pop().toLowerCase();
  return !_BINARY_EXTENSIONS.has(ext);
}

// Minimal glob support for includeGlob/excludeGlob: '*' (any run of chars,
// not crossing a '/') and '**' (any run of chars, crossing '/'). Matches
// grep.js's own usage (opts.includeGlob = activePath, an exact file path
// with no wildcards -- see kodex/webui/js/ui/grep.js), while still
// supporting a real glob pattern for any future caller.
function globToRegExp(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const withWildcards = escaped.replace(/\*\*/g, " ").replace(/\*/g, "[^/]*").replace(/ /g, ".*");
  return new RegExp(`^${withWildcards}$`);
}

const _grepQueryCache = new Map();

async function searchTextStatic(query, { regex, caseSensitive, includeGlob, excludeGlob, limit = 50, offset = 0 } = {}) {
  // Matches the live route's own guard (kodex/server/routes/search.py
  // rejects an empty query with 400 INVALID_REQUEST) -- without this,
  // an empty pattern's zero-length match never advances a global
  // RegExp's lastIndex, hanging the tab in an infinite loop below.
  if (!query) {
    throw new ApiError(400, "INVALID_REQUEST", "'query' is required");
  }

  const cacheKey = `${query}::${!!regex}::${!!caseSensitive}::${includeGlob || ""}::${excludeGlob || ""}`;
  let allMatches = _grepQueryCache.get(cacheKey);

  if (!allMatches) {
    const tree = await loadStaticJson("__kodex/tree.json");
    let files = collectAllFiles(tree).filter((f) => isSearchableFile(f.name));
    if (includeGlob) {
      const includeRe = globToRegExp(includeGlob);
      files = files.filter((f) => includeRe.test(f.path));
    }
    if (excludeGlob) {
      const excludeRe = globToRegExp(excludeGlob);
      files = files.filter((f) => !excludeRe.test(f.path));
    }

    // Matches the live default: fixed-string (not regex) and
    // case-insensitive unless explicitly requested otherwise
    // (kodex/search.py's own regex=False/case_sensitive=False defaults).
    const regexSource = regex ? query : escapeRegExp(query);
    const regexFlags = caseSensitive ? "g" : "gi";

    const batches = await limitConcurrency(
      files.map((file) => async () => {
        try {
          const res = await xFetch(encodePathForFetch(file.path));
          if (!res.ok) return [];
          const text = await res.text();
          const re = new RegExp(regexSource, regexFlags);
          const rows = [];
          let match;
          while ((match = re.exec(text))) {
            const lineStart = text.lastIndexOf("\n", match.index - 1) + 1;
            const lineEnd = text.indexOf("\n", match.index);
            const preview = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd).trim();
            const line = text.slice(0, match.index).split(/\r?\n/).length;
            rows.push({ path: file.path, line, column: match.index - lineStart + 1, preview });
            // A user-supplied regex (e.g. "a*") can zero-length-match --
            // without this, re.lastIndex never advances and the loop
            // never terminates (belt-and-suspenders alongside the
            // empty-query guard above, which only covers query === "").
            if (match[0].length === 0) re.lastIndex += 1;
          }
          return rows;
        } catch {
          return [];
        }
      }),
      8,
    );

    allMatches = batches.flat().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
    _grepQueryCache.set(cacheKey, allMatches);
  }

  const total = allMatches.length;
  return { results: allMatches.slice(offset, offset + limit), total, limit, offset };
}

export function searchText(query, { regex, caseSensitive, includeGlob, excludeGlob, limit, offset } = {}) {
  if (STATIC) return searchTextStatic(query, { regex, caseSensitive, includeGlob, excludeGlob, limit, offset });
  return request("/search/text", {
    params: {
      query, regex, case_sensitive: caseSensitive,
      include_glob: includeGlob, exclude_glob: excludeGlob, limit, offset,
    },
  });
}

// --- Indexing / tasks ---

export async function getIndexStatus() {
  if (STATIC) {
    const meta = await loadStaticJson("__kodex/xref/meta.json");
    return {
      state: "idle",
      version: meta.version,
      last_indexed_at: meta.generated_at,
      progress: { processed: meta.file_count, total: meta.file_count },
    };
  }
  return request("/index/status");
}

export async function rebuildIndex(reason = "manual") {
  if (STATIC) throw new StaticUnavailableError("Index rebuild");
  return request("/index/rebuild", { method: "POST", body: { reason } });
}

export function getTask(taskId) {
  if (STATIC) throw new StaticUnavailableError("Background tasks");
  return request(`/tasks/${encodeURIComponent(taskId)}`);
}

// --- Live push ---

const WS_RECONNECT_BASE_MS = 1000;
const WS_RECONNECT_MAX_MS = 15000;
const POLL_INTERVAL_MS = 3000;

/**
 * Subscribe to reindex/task lifecycle events over WS /api/v1/events, with an
 * automatic reconnect (exponential backoff) and a polling fallback against
 * /api/v1/index/status while disconnected — the one reconnect strategy
 * docs/API.md calls for, not a second data path: the fallback only ever
 * synthesizes a "reindex-done" event when the polled version actually moves,
 * and stands down the moment the socket reconnects.
 *
 * handlers.onEvent(event) is called for every event, real or
 * fallback-synthesized. handlers.onConnectionChange(state) is called with
 * "connected" | "disconnected" | "polling" for UI status indicators (the
 * Diagnostics Panel).
 *
 * @param {{onEvent?: (event: object) => void, onConnectionChange?: (state: string) => void}} handlers
 * @return {{close: () => void}} call .close() to tear down the subscription
 *   (reconnect timers, poll interval, open socket) — used on page teardown.
 */
export function connectEvents(handlers = {}) {
  const onConnectionChange = handlers.onConnectionChange || (() => {});

  if (STATIC) {
    // No backend to push events from, and nothing ever changes after
    // generation -- report the dedicated "static" state (distinct from
    // "disconnected", which diagnostics.js renders as "Reconnecting…/Lost
    // connection" -- misleading here, since there was never a connection
    // to lose) once, and hand back a no-op close(), rather than
    // attempting a WebSocket connection that could never succeed.
    onConnectionChange("static");
    return { close() {} };
  }

  const onEvent = handlers.onEvent || (() => {});

  let ws = null;
  let closedByCaller = false;
  let reconnectAttempt = 0;
  let reconnectTimer = null;
  let pollTimer = null;
  let lastKnownVersion = null;

  function wsUrl() {
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    return `${scheme}//${location.host}${BASE}/events`;
  }

  function startPolling() {
    if (pollTimer) return;
    onConnectionChange("polling");
    pollTimer = setInterval(async () => {
      try {
        const status = await getIndexStatus();
        if (lastKnownVersion !== null && status.version !== lastKnownVersion) {
          onEvent({ type: "reindex-done", version: status.version });
        }
        lastKnownVersion = status.version;
      } catch (e) {
        logit.warn("EVENTS", `Polling fallback failed: ${e?.message || e}`);
      }
    }, POLL_INTERVAL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function scheduleReconnect() {
    if (closedByCaller) return;
    startPolling();
    const delay = Math.min(WS_RECONNECT_BASE_MS * 2 ** reconnectAttempt, WS_RECONNECT_MAX_MS);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(connect, delay);
  }

  function connect() {
    if (closedByCaller) return;
    try {
      ws = new WebSocket(wsUrl());
    } catch (e) {
      logit.warn("EVENTS", `WebSocket construction failed: ${e?.message || e}`);
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      reconnectAttempt = 0;
      stopPolling();
      onConnectionChange("connected");
      logit.info("EVENTS", "WebSocket connected");
    };

    ws.onmessage = (msg) => {
      let event;
      try {
        event = JSON.parse(msg.data);
      } catch (e) {
        logit.warn("EVENTS", `Malformed event payload: ${e?.message || e}`);
        return;
      }
      if (event.type === "reindex-done" && typeof event.version === "number") {
        lastKnownVersion = event.version;
      }
      onEvent(event);
    };

    ws.onerror = () => {
      // onclose always fires right after in every browser -- the reconnect
      // logic lives there, not here, so there's nothing to do on its own.
    };

    ws.onclose = () => {
      ws = null;
      if (closedByCaller) return;
      onConnectionChange("disconnected");
      scheduleReconnect();
    };
  }

  connect();

  return {
    close() {
      closedByCaller = true;
      stopPolling();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    },
  };
}
