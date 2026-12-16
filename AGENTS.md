# Image Forensics Studio

A browser-only image inspection workspace. Vite builds a static PWA served by Cloudflare Workers Static Assets. Files, analysis and case storage stay on the device. Keep the app usable offline. Never send case data to external services.

## Working with the owner

- Be concise and direct. Lead with the answer or result. For a feature walkthrough, give the tool and tab, how to use it, what the output means and its limits.
- When asked to investigate and fix, reproduce the issue, trace the cause, check sibling tools for the same problem and verify the fix. For visual regressions, compare with the last known good revision or production when available.
- Check Git status and the diff before editing. Other threads may have work in progress. Read related threads when scope or ownership is unclear. Keep unrelated changes intact.
- Keep project documentation focused on usage, architecture, algorithms and methodology. Leave agent plans and task logs out of the docs.

## Analysis and performance

- Start with `docs/architecture.md` and `docs/algorithms.md`. The workbench lives in `src/static/`. Follow the existing split between the UI, the inspector worker for file bytes and the analysis worker for pixel processing.
- Preserve original bytes for file inspection, hashes and exports. Distinguish source data from decoded previews and derived images. Zoom and display settings must not change measurements.
- Use established methods and validate against known samples. Report measurements and candidates for manual review. Explain likely false positives and limitations. Never infer authenticity from a flag or turn results into a verdict.
- Show tabs immediately. Run cheap checks automatically and defer expensive work until the relevant tool or tab opens. Keep independent tools responsive. Scope progress, flags and results to the correct target and tab. Discard stale results after switching images.
- Benchmark performance changes before and after with the same inputs and settings. Compare output quality as well as runtime and resource use. Disclose any sampling or resolution trade-offs.

## Workbench design

- Match the existing typography, spacing, icons, controls and interaction patterns. Reuse shared components and styles. Check alignment visually, including dots beside text, long filenames and narrow layouts.
- Keep the image central. Show only controls and results relevant to the active tab in the right sidebar. Remove redundant headings, counts and explanatory panels. Put interpretation help beside the output.
- Put the most useful result first. Use subtabs for distinct outputs or modes with different controls. Put the output name and download action together above the image. Avoid duplicate generic labels and empty gaps.
- Give useful defaults and apply inexpensive slider and toggle changes live. Keep necessary Run controls beside the title. Preserve shared zoom, pan, lens and original comparison where applicable. Keep image clicks available for inspection.

## Verification

- Use `npm ci` for a clean install and `npm run dev` for local work. Add focused regressions under `tests/`. Run `npm test` and `npm run build` for code changes. Use `npm run preview` to check the built PWA and generated service worker.
- For UI work, test the changed flow in the T3 browser with real files from `image-forensics-sample-images/` when available. Inspect the rendered layout and confirm controls actually change the output. Exercise relevant tabs, target switching, progress, comparison and downloads. Report any checks you could not run.

## Git workflow

When asked to commit, review the pending diff and stage only the requested work, including individual hunks where needed. Group independent changes into coherent commits. Treat folding, reordering, pushing and deploying as separate actions that need a request.

## Commit messages

Use a descriptive, imperative subject that names the change. Add a body that explains what changed and why, with enough context for someone to understand the commit from Git history. Include relevant behavior changes, trade-offs, and verification when they help explain the change. When squashing commits, write a new message that covers all substantive changes in the combined commit.
