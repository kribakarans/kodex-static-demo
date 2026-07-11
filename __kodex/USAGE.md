# Kodex — Usage Guide

Kodex is a **read-only, backend-driven source code explorer and cross-reference engine**.
It lets you browse large codebases offline, navigate symbol definitions and references,
and search across files — kept live by a local backend that reindexes changes as you make them.

## Table of Contents

1. Layout Overview
2. Header Bar
3. File Explorer (Left Panel)
4. Editor Area (Centre)
5. Workspace Panel (Right)
6. Status Bar
7. Tab Management
8. Symbol Navigation (XREF)
9. Grep Search
10. File Tags
11. Resizing Panels
12. Keyboard Shortcuts
13. Editor Context Menu
14. Monaco Editor Features

## Layout Overview

```
┌───────────────────────────────────────────────────────────────┐
│  HEADER BAR  [logo | title]         [nav | repo | ? | ⊘ | ⊞] │
├─────────────┬──────────────────────────┬──────────────────────┤
│             │  tabs and editor-tools   │                      │
│  XPLORER    │ ─────────────────────────│  WORKSPACE           │
│ (file tree) │  breadcrumbs             │  XREF / Grep / Tags  │
│             │ ─────────────────────────│                      │
│             │  EDITOR / PREVIEW        │                      │
│             │  (read-only Monaco)      │                      │
├─────────────┴──────────────────────────┴──────────────────────┤
│  STATUS BAR  [ lang |     status message     | Ln,Col info]   │
└───────────────────────────────────────────────────────────────┘
```

The left and right panels are **resizable** by dragging the gutters between them.

## Header Bar

The header spans the full width above all panels.

| Element | Description |
|---------|-------------|
| **Logo** | Kodex logo — decorative |
| **Title** | Project / app name set at build time |
| **◀ Back** | Navigate backward in file history (`Alt+←`) |
| **▶ Forward** | Navigate forward in file history (`Alt+→`) |
| **`</>` Repository** | Opens the project repository URL in a new browser tab (only active when a `--repo-url` was supplied at build time) |
| **`?` Help** | Opens this USAGE.md file in the editor |
| **⊘ Clear Cache** | Clears the browser's local tree/UI-state cache and reloads |
| **⊞ Toggle Workspace** | Shows or hides the right Workspace panel (`Alt+P`) |

## File Explorer (Left Panel)

The left panel is a collapsible file tree, fetched live from `GET /api/v1/tree`.

### Controls

| Control | Action |
|---------|--------|
| Click a folder | Expand / collapse |
| Click a file | Open file in editor |
| **Expand All** icon (`⊞`) | Expand every folder in the tree |
| **Collapse All** icon | Collapse every folder in the tree |
| **Search** icon | Toggle the file-name filter input |

### File Search

When the search input is visible, type to filter visible files by name (partial match,
case-insensitive). Clear the input to restore the full tree.

### Footer

Displays directory, file, and total size statistics for the indexed workspace.

## Editor Area (Centre)

The central panel hosts the read-only **Monaco** editor and an optional preview pane.

### Toolbar

Located above the tab strip, the toolbar contains:

| Icon | ID | Action | Shortcut |
|------|----|--------|----------|
| 👁 Eye | `editor-preview` | Toggle markdown / HTML preview | `Alt+V` |
| 🔗 Link | `editor-permalink` | Copy permalink (URL with file path + line) to clipboard | - |
| 📋 Copy | `editor-copy-path` | Copy current file path to clipboard | - |
| 🔍 Search | `editor-search` | Open Monaco find bar (`Ctrl+F`) | `Ctrl+F` |
| `⏎` Wrap | `editor-wrap` | Toggle word wrap | `Alt+C` |
| 🗺 Map | `editor-minimap` | Toggle minimap | `Alt+M` |
| ⬇ Download | `editor-save` | Download the current file | `Ctrl+S` |

### Breadcrumbs

The breadcrumb bar below the toolbar shows the path of the currently active file,
with each segment as a clickable link that opens the parent folder or file.

### Preview Pane

Toggle with the **Eye** button or `Alt+V`. Supported file types:

| Format | Renderer |
|--------|----------|
| Markdown (`.md`) | `markdown-it` + `highlight.js` |
| HTML (`.html`) | Sandboxed `<iframe>` |
| Images | Inline `<img>` |
| Audio / Video | Native `<audio>` / `<video>` |
| Word (`.docx`) | Fallback viewer |
| PowerPoint (`.pptx`) | Fallback viewer |
| Excel (`.xlsx`) | Fallback viewer |

## Workspace Panel (Right)

The right panel contains three tabs: **XREF**, **Grep**, and **Tags**.

Toggle panel visibility with the **⊞** header button or `Alt+P`.

### XREF Tab

Cross-reference results for a symbol under the cursor or from a search.

Triggered by:
- Right-clicking a symbol in the editor → **Go to Definition / Declaration / References**
- `F12` / `Alt+D` (Go to Definition)
- `Alt+Shift+D` (Go to Declaration)
- `Shift+F12` / `Alt+R` (Find References in file)
- `Alt+Shift+R` (Find All References — workspace)
- `Alt+X` (open XREF workspace search)
- `Alt+Shift+X` (open XREF file search)

Results show file path and line number; clicking a result navigates to that location.

### Grep Tab

Full-text search across files in the workspace.

Triggered by:
- `Alt+G` (workspace-wide grep)
- `Alt+Shift+G` (grep in current file only)

Type a pattern (plain text or regex) and press **Enter**. Results are grouped by file.
Click any result to jump directly to that line.

### Tags Tab

Displays the symbol outline of the currently active file (functions, classes, macros,
etc.) derived from the XREF index.

Triggered by:
- `Alt+T` (activate Tags tab)
- Switching to a new file automatically refreshes the tag list

Click any symbol to jump to its definition line in the editor.

## Status Bar

The status bar spans the bottom of the application.

| Zone | Content |
|------|---------|
| **Vendor** | "Powered by Kodex" logo |
| **Status Left** | File icon + language identifier of the active file |
| **Status Centre** | Contextual messages (loading, navigation, errors) |
| **Status Right** | `Ln N, Col N • WRAP: ON/OFF • MINIMAP: ON/OFF` |

## Tab Management

Multiple files can be open simultaneously as tabs above the editor.

| Action | How |
|--------|-----|
| Open file | Click in file tree |
| Switch tab | Click tab, or `Alt+`` ` (cycle), or `Alt+1`–`Alt+9` (by position) |
| Close tab | Click the `×` on the tab, or `Alt+W` |
| Reopen closed tab | `Alt+O` |
| Open in new browser tab | `Alt+N` (opens current file in a standalone viewport) |

Tabs persist across page reloads via `localStorage`.

## Symbol Navigation (XREF)

Kodex queries the live backend's symbol index (`/api/v1/symbols/*`) for every
navigation — never a prebuilt static index, and never client-side scanning.

### Jump to Definition

1. Click on a symbol name in the editor.
2. Press `F12` or `Alt+D`, or right-click → **Go to Definition**.
3. The editor jumps to the definition file and line.

### Jump to Declaration

1. Click on a symbol name.
2. Press `Alt+Shift+D` or right-click → **Go to Declaration**.

### Find References

| Scope | Trigger |
|-------|---------|
| Current file | `Shift+F12` or `Alt+R` |
| Entire workspace | `Alt+Shift+R` |

Results appear in the **XREF** tab of the Workspace panel.

### Workspace Symbol Search

Press `Alt+X` to open a symbol search across the entire index.
Type a symbol name to filter; click a result to navigate.

## Grep Search

Full-text search using pre-indexed content.

| Action | Shortcut |
|--------|----------|
| Grep workspace | `Alt+G` |
| Grep current file | `Alt+Shift+G` |

Enter a search term (supports regex) and press **Enter**.
Results are grouped by file; click any match to navigate to that line.

## File Tags

The **Tags** tab shows an outline of the active file's symbols.

- Press `Alt+T` to focus and activate the Tags tab.
- Symbols are grouped by kind (functions, macros, structs, etc.).
- Click any entry to jump to that symbol in the editor.

## Resizing Panels

- **Drag** the vertical gutter between left panel and editor, or between editor and right panel.
- **Double-click** a gutter to reset that panel to its default width.
- Panel widths are saved in `localStorage` and restored on reload.
- Minimum width: **160 px** per panel.

## Keyboard Shortcuts

### Global / Editor Shell

| Shortcut | Action |
|----------|--------|
| `Alt+←` / `Alt+↓` | Navigate Back |
| `Alt+→` / `Alt+↑` | Navigate Forward |
| `Alt+W` | Close active tab |
| `Alt+O` | Reopen last closed tab |
| `` Alt+` `` | Switch to next tab |
| `Alt+1` … `Alt+9` | Switch to tab by index |
| `Alt+N` | Open current file in new browser tab |
| `Alt+P` | Toggle Workspace panel |
| `Alt+T` | Activate Tags tab |
| `Alt+V` | Toggle preview |
| `Alt+M` | Toggle minimap |
| `Alt+C` | Toggle word wrap |
| `Ctrl+S` | Download active file |
| `Alt+X` | XREF workspace symbol search |
| `Alt+Shift+X` | XREF file symbol search |
| `Alt+G` | Grep workspace |
| `Alt+Shift+G` | Grep current file |

### Editor (Monaco) — when editor is focused

| Shortcut | Action |
|----------|--------|
| `F12` | Go to Definition |
| `Alt+D` | Go to Definition |
| `Alt+Shift+D` | Go to Declaration |
| `Shift+F12` | Find References (file) |
| `Alt+R` | Find References (file) |
| `Alt+Shift+R` | Find All References (workspace) |
| `Ctrl+F` | Open find bar |
| `Ctrl+G` | Go to line |
| `Ctrl+Home` / `Ctrl+End` | Jump to start / end of file |

## Editor Context Menu

Right-click anywhere in the editor to access:

| Menu Item | Action |
|-----------|--------|
| Go to Definition | Jump to symbol definition (`F12`) |
| Go to Declaration | Jump to symbol declaration (`Alt+Shift+D`) |
| Go to References | Find references in current file (`Shift+F12`) |
| Find All References | Find references across workspace (`Alt+Shift+R`) |

> These items are enabled only when the cursor is on a recognized symbol.

## Monaco Editor Features

The Monaco editor is **read-only**. Editing and saving are not supported.

Available read-only features:

- **Syntax highlighting** — automatic language detection from file extension
- **Find bar** — `Ctrl+F`; supports regex, case-sensitive, and whole-word modes
- **Go to Line** — `Ctrl+G`
- **Code folding** — click fold chevrons in the gutter
- **Bracket matching** — hover over a bracket to see its pair highlighted
- **Hover documentation** — hover over a symbol for type information (when available)
- **Minimap** — scrollable overview on the right edge; toggle with `Alt+M`
- **Word wrap** — toggle with `Alt+C`

## Build-Time Configuration

Kodex is generated by `kodex-build`.

Key options:

| Flag | Default | Description |
|------|---------|-------------|
| `[app_name]` | `Kodex` | Title displayed in the header |
| `[repo_url]` | `#` | URL opened by the **`</>` Repository** icon in the header |
| `--skip-xref` | off | Skip XREF index generation (faster rebuild) |
| `--all-tags` | off | Include all ctags symbol kinds |
| `--verbose` | off | Enable verbose/debug logging |

Example:

```bash
kodex-build "Linux Kernel" https://github.com/torvalds/linux /path/to/linux
```

---
