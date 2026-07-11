// -----------------------------------------------------------------------------
// Copyright (c) 2026 Kirubakaran
// SPDX-License-Identifier: MIT
// File        : diff.js
// Description : Provides Monaco language registration for Git diff/patch syntax.
// -----------------------------------------------------------------------------

/**
 * Monaco language support for unified diffs / Git patches (.diff, .patch),
 * covering output from `git diff`, `git format-patch`, and `git show`:
 *  - "diff --git a/... b/..." / "index <hash>..<hash>" -> 'diffHeader'
 *  - "--- a/path" / "+++ b/path" (old/new file markers)  -> 'diffHeader'
 *  - "@@ -l,s +l,s @@ context" (hunk headers)             -> 'diffHunk'
 *  - Added lines ("+...")                                  -> 'diffAdded'
 *  - Removed lines ("-...")                                -> 'diffRemoved'
 *  - Context lines (leading space) and everything else     -> default (unstyled)
 *  - Rename/copy/mode-change/binary/no-newline metadata    -> 'diffMeta'
 *  - "From"/"Date"/"Subject" email headers (format-patch)  -> 'diffMeta'
 *
 * Token colors are defined on a new theme ("kodex-dark") that inherits
 * every rule from Monaco's built-in "vs-dark" (inherit: true) and only adds
 * the five diff-specific token names above -- no other language's coloring
 * changes, since nothing else ever produces these token names.
 */
import { logit } from "../../lib/status.js";

export const KODEX_DIFF_THEME = "kodex-dark";

export function registerDiffLanguage(monaco) {
  logit.info('LANG', "registering Monaco language: diff");

  monaco.languages.register({
    id: "diff",
    extensions: [".diff", ".patch"],
    aliases: ["Diff", "diff", "patch", "Git Diff"],
    mimetypes: ["text/x-diff", "text/x-patch"],
  });

  monaco.languages.setLanguageConfiguration("diff", {
    brackets: [],
    autoClosingPairs: [],
    surroundingPairs: [],
  });

  // Monarch tokenizer. Order matters: more specific line-anchored patterns
  // ("---"/"+++" file markers, "@@" hunks) must come before the generic
  // single-character "+"/"-" added/removed catch-alls, since e.g. "---"
  // would otherwise be swallowed by a bare "-" rule. Every rule matches a
  // whole line in one shot (no nested state machine, no backtracking-prone
  // patterns) -- Monarch already tokenizes incrementally line-by-line, so
  // this stays fast on large patches (thousands of hunks) the same way it
  // is on small ones.
  monaco.languages.setMonarchTokensProvider("diff", {
    defaultToken: "",
    tokenizer: {
      root: [
        // git format-patch email preamble
        [/^From [0-9a-f]{7,40} .*$/, "diffMeta"],
        [/^(From|Date|Subject):.*$/, "diffMeta"],

        // File header block
        [/^diff --git .*$/, "diffHeader"],
        [/^index [0-9a-f]+\.\.[0-9a-f]+.*$/, "diffMeta"],
        [/^--- .*$/, "diffHeader"],
        [/^\+\+\+ .*$/, "diffHeader"],

        // Hunk header: @@ -l,s +l,s @@ optional trailing context
        [/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@.*$/, "diffHunk"],

        // Rename/copy/mode-change/binary metadata
        [/^(old mode|new mode|deleted file mode|new file mode) \d+$/, "diffMeta"],
        [/^(rename|copy) (from|to) .*$/, "diffMeta"],
        [/^(dis)?similarity index \d+%$/, "diffMeta"],
        [/^Binary files .* differ$/, "diffMeta"],
        [/^GIT binary patch$/, { token: "diffMeta", next: "@binaryPatch" }],
        [/^\\ No newline at end of file$/, "diffMeta"],

        // Added / removed / context content lines
        [/^\+.*$/, "diffAdded"],
        [/^-.*$/, "diffRemoved"],
        [/^ .*$/, ""],
      ],

      // GIT binary patch bodies (base85-encoded literal/delta blocks) --
      // no internal structure worth tokenizing, just keep it visually
      // distinct as metadata until the blank line that ends the block.
      binaryPatch: [
        [/^$/, { token: "", next: "@pop" }],
        [/^literal \d+$/, "diffMeta"],
        [/^delta \d+$/, "diffMeta"],
        [/^.*$/, "diffMeta"],
      ],
    },
  });

  monaco.editor.defineTheme(KODEX_DIFF_THEME, {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "diffHeader", foreground: "d2a8ff", fontStyle: "bold" },
      { token: "diffHunk", foreground: "79c0ff", fontStyle: "bold" },
      { token: "diffAdded", foreground: "3fb950" },
      { token: "diffRemoved", foreground: "f85149" },
      { token: "diffMeta", foreground: "8b949e" },
    ],
    colors: {},
  });

  logit.info('LANG', "Monaco diff language registered");
}
