# LitheXPDF Roadmap

This document tracks feature milestones, planned work, and long-term goals.
Current stable release: **v0.3.0**

---

## Released

### v0.1.0 — Initial preview (Windows x64)
- Continuous PDF viewing with smooth vertical scroll
- Multi-document tab strip with single active worker model
- Page navigation (arrows, keyboard shortcuts, page-number jump)
- Zoom (per-tab), rotation (90° steps), fit-to-width
- Full-document text search (Ctrl+F) with case/whole-word options
- Per-document bookmarks, persisted between sessions
- Print support — custom page selector + native Windows printer dialog
- Recent files list
- Dark / light theme (follows system preference or manual toggle)
- Windows file association (.pdf) — set as default handler from Options
- Bounded page preloading with four render modes (On-demand → Maximum)

### v0.1.1 — Windows integration & styling fixes (Windows x64)
- Windows Default Apps handler registration refinements
- App icon and packaging adjustments
- Quality vs. Speed render-density mode preference

### v0.2.0 — Text, Tabs, Session & Dual Architecture (Windows x64 + x86)
- **Text selection and copy** — click-drag to select text directly on rendered pages; Ctrl+C copies to clipboard
- **Session restore** — all open tabs and per-document scroll positions survive app restart
- **Tab drag-to-reorder** — HTML5 drag-and-drop tab organization
- **Tab right-click context menu** — Close, Close Others, Close to Right, Close All, Pin, Duplicate, Show in Explorer, Copy path
- **Show in Explorer** — highlights the selected PDF file in Windows Explorer
- **Official 32-bit (x86) and 64-bit (x64) installers** — fully separated architecture pipelines, per-arch PDFium DLL packaging, and WiX component architecture alignment

### v0.2.1 — Page export, selection & UI polish (Windows x64 + x86)
- **Export current page as PNG or JPEG** — saves the active page in original orientation via native Windows Save As dialog with `{document}-page-{page}.{ext}` naming
- **Smooth bordered text selection** — continuous per-line light-blue overlay with 1px outline, word-level span coalescing (double-click word selection), percentage positioning across resize/zoom/rotation, and strict cross-tab cache isolation
- **UI & licensing polish** — GNU GPLv3 license migration, redesigned About and Options dialogs, and dynamic Cargo version synchronization

### v0.3.0 — UI Redesign, Navigation Sidebar, Search Highlights, Encrypted PDFs & Updater (Windows x64 + x86)
- **Redesigned reader UI** — single-row top bar with grouped controls (subtle scale-up when maximized), tabbed Preferences modal (`Rendering`, `Reading & Session`, `Updates`, `Windows`), Keyboard Shortcuts cheatsheet (`F1` / `?`), and tab-bar overflow scroll + searchable All-Tabs switcher
- **Collapsible navigation sidebar (`Ctrl+B`, open by default)** — lazy-rendered bounded page thumbnails (24-image LRU), PDF Table of Contents (outline tree), and unified bookmarks pane
- **On-page search highlighting** — floating `Ctrl+F` Find bar with yellow match overlays, orange active-match focus scrolling, Next/Prev (`Enter`/`Shift+Enter`/`F3`), and expandable match list
- **Clickable PDF hyperlinks** — internal page destinations and validated external `http(s)`/`mailto` links
- **Encrypted PDF support** — password unlock dialog with incorrect-password retry and clean cancel handling
- **Reading Page Filters** — non-destructive `Normal` (default), `Dark page`, and `Warm sepia` page filters toggled manually per session
- **Background page preloading & Preferences UX** — defaults to Standard (3 pages ahead) with corrected display-density scaling, mode-aware decoded cache budgets, clear page-scrolling speed/RAM badges, and hover/click `(i)` details
- **In-app GitHub Releases updater** — native Windows WinHTTP client checking latest releases at startup (configurable) or manually, with strict GitHub host allowlist, MSI magic-byte validation, and architecture-matched `x64`/`x86` installer download & launch
- **Performance & CI upgrades** — Fast/Sub PNG worker encoding, Rust-side word coalescing in `GET_TEXT_LAYER`, debounced smooth zoom + `Ctrl+Wheel`, modularized TypeScript architecture, and automated `windows-x86` CI builds

---

## Upcoming

### v0.3.x — Annotation layer
Core annotation support saved as a copy of the original document:

- **Highlight** — select text, apply a color highlight (yellow, green, pink)
- **Freehand drawing** — pen/pencil strokes over any page
- **Sticky notes** — place a comment box anywhere on a page
- Annotations always save as `{filename} (annotated).pdf`; original is never overwritten
- Annotation toolbar with mode buttons (pointer, highlight, pen, note)

### v0.4.0 — Export and extraction
- Copy selected text as formatted Markdown
- Table detection and CSV export for selected table regions

### v0.5.0 — Advanced viewing modes
- Presentation / fullscreen reading mode
- Two-page side-by-side view
- Robust recovery dialogs on corrupt or unsupported PDFs

### v1.0.0 — Stable release gates
Before tagging 1.0:

- Authenticode code-signing certificate to eliminate SmartScreen warnings
- Clean install and uninstall verified on fresh Windows 10 and Windows 11 environments
- Automated test coverage in CI (TypeScript, Rust unit, and packaged installer checks)
- Full dependency audits clean (`pnpm audit` and `cargo audit`)
- Full keyboard-only navigation throughout the application
- WCAG 2.1 AA color contrast compliance in both dark and light themes

---

## Out of scope
- Linux or macOS support (Windows-first focus)
- In-browser extension or web application
- Optical Character Recognition (OCR) for scanned images
- PDF document authoring / form filling
- Cloud synchronization or mandatory user accounts
