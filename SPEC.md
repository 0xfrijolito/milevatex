> **Historical Note:** This document is the original MVP specification for Web LaTeX, preserved for architectural context. For the current architecture, production Cloudflare Workers/R2 stack, Solarized Light/Dark design system, and full feature set, see [`README.md`](./README.md) and [`DEPLOY.md`](./DEPLOY.md).

# Project Specification: Collaborative Client-Side LaTeX Editor (MVP)

## 1. Core Objective & Constraints

Build an ultra-lightweight, open-source, real-time collaborative LaTeX editor that runs 100% in the browser (client-side) with zero backend databases for the MVP.

### Strict Tech Stack (Do Not Deviate)

- **Bundler:** Vite (vanilla template, pure ES Modules).
- **Language & Styling:** Vanilla JavaScript (ES2022+) and native CSS3 (CSS Grid/Flexbox). **NO** React, Vue, Svelte, Tailwind, or heavy UI frameworks.
- **Code Editor:** CodeMirror 6 (`codemirror`, `@codemirror/lang-latex`).
- **CRDT & P2P Sync:** Yjs (`yjs`), `y-webrtc`, and `y-codemirror.next`.
- **LaTeX Compiler Engine:** Precompiled WebAssembly `pdflatex` (e.g., SwiftLaTeX / BusyTeX) running strictly inside a native Web Worker.
- **PDF Viewer:** Native HTML `<iframe>` rendering Blob URLs. **NO** PDF.js or external viewer libraries.
- **Export:** `jszip` for bundling project files + compiled PDF.
- **Caching:** Native Browser Service Worker (Cache API) for `.wasm` and `.data` assets.

---

## 2. Architecture & File Structure

Maintain this flat, modular architecture so future features (cloud persistence, telemetry, CDN package resolution) can hook into clean boundaries without rewriting the core:

```text
/
|-- index.html              # 3-pane layout: File Tree, Editor, PDF Preview + Top Toolbar
|-- style.css               # CSS Grid layout, dark theme, error log modal/drawer
|-- src/
|   |-- main.js             # App entry point, UI event listeners, DOM bindings
|   |-- collaboration.js    # Yjs Doc initialization, WebRTC provider, state observers
|   |-- compiler-bridge.js  # Main-thread wrapper managing the Web Worker & Blob URL lifecycle
|   |-- exporter.js         # JSZip bundling logic
|   |-- worker.js           # Isolated Web Worker running WASM LaTeX + Emscripten MEMFS
|-- public/
    |-- sw.js               # Service Worker caching /wasm/* requests
    |-- wasm/               # Precompiled pdflatex.wasm, pdflatex.js, and base texlive bundle
```

---

## 3. MVP Functional Requirements

### A. Ephemeral P2P Collaboration (`src/collaboration.js`)

1. **Room Routing:** On load, check `window.location.hash`. If empty, generate an 8-character random room ID (`#room-xxxxxxxx`) and update the URL without reloading.
2. **Shared State (`Y.Doc`):**
   - `ydoc.getText('main.tex')`: Bound directly to CodeMirror 6.
   - `ydoc.getMap('files')`: Stores additional project files (`filename -> { type: 'text' | 'binary', content: string | Uint8Array }`). Enforce a **2MB per-file limit** for binary assets (`.png`, `.jpg`, `.bib`) to prevent WebRTC data channel congestion.
3. **DOM Sync:** Attach `.observe()` listeners to the `files` map to re-render the sidebar file list whenever a peer adds, renames, or deletes a file.

### B. Isolated WASM Compilation (`src/worker.js` & `src/compiler-bridge.js`)

1. **Manual Trigger Only:** Compilation **MUST ONLY** run when the user clicks **Compile** or presses `Ctrl+Enter`. **NEVER** trigger compilation on editor `onChange` or sync it over WebRTC.
2. **Snapshot Execution:** On compile, `compiler-bridge.js` extracts a snapshot of all files in `Y.Doc` and sends `{ type: 'COMPILE', files }` to `worker.js`.
3. **Virtual Filesystem (MEMFS):** `worker.js` clears `/project` in Emscripten's virtual RAM filesystem, writes all snapshot files, executes `pdflatex -interaction=nonstopmode main.tex`, and reads `/project/main.pdf` and `/project/main.log`.
4. **Memory Safety:** Return the PDF as a `Uint8Array` using Transferable Objects: `postMessage(payload, [pdfBuffer.buffer])`. In `compiler-bridge.js`, **ALWAYS** call `URL.revokeObjectURL(previousPdfUrl)` before assigning a new Blob URL to the `<iframe>`.
5. **Error Handling:** Parse `main.log`. If compilation fails or produces warnings, display the parsed log lines in a collapsible bottom console panel in the UI.

### C. Local Caching & Export (`public/sw.js` & `src/exporter.js`)

1. **Offline/Fast Reload:** `sw.js` must intercept all `fetch` events matching `/wasm/` and cache them in `CacheStorage` (cache-first strategy) so the 50–100MB compiler bundle downloads only once per browser.
2. **ZIP Export:** Clicking **Download ZIP** packages all entries from `ydoc.getMap('files')` plus the latest compiled `main.pdf` into `project.zip`.

---

## 4. Architectural Hooks for Future Phases (Design for Extensibility)

Do not implement these in the MVP, but keep interfaces decoupled so they can be plugged in later:

1. **Dynamic TeX Package CDN Resolution (Phase 2):**
   - Structure `worker.js` file-system lookup hooks so missing `.sty`/`.cls` files (`ENOENT` in MEMFS) can later be intercepted and fetched on-demand from a static object store (e.g., Cloudflare R2) using a TeX Live `ls-R` index, then persisted to IndexedDB.
2. **Cloud Persistence & Auth Adapter (Phase 3):**
   - Keep `collaboration.js` agnostic to the network provider. Design the `Y.Doc` initialization so a `y-websocket` provider (backed by PostgreSQL/S3 with RBAC permissions for research teams) can run alongside or replace `y-webrtc` without touching CodeMirror or the compiler.
3. **Structured Telemetry & Automated Triage (Phase 4):**
   - Ensure `compiler-bridge.js` emits standardized JSON execution events: `{ status, durationMs, missingPackages: [], errorType: 'USER_SYNTAX' | 'SYSTEM_WASM' | 'NETWORK' }`. Separating user LaTeX syntax errors from system/dependency anomalies will allow future anomaly-detection models and LLM triage pipelines to diagnose broken packages without noise.

---

## 5. Agent Swarm Execution Order

- **Agent 1 (UI & State):** Build `index.html`, `style.css`, `src/main.js`, and `src/collaboration.js`.
  - *Deliverable:* Two incognito tabs syncing text and uploaded files via WebRTC.
- **Agent 2 (Compiler & Worker):** Integrate `pdflatex.wasm` in `src/worker.js` and `src/compiler-bridge.js`.
  - *Deliverable:* Clicking **Compile** renders a valid PDF in the `<iframe>` and displays `main.log` on syntax errors.
- **Agent 3 (Caching & Export):** Implement `public/sw.js` and `src/exporter.js`.
  - *Deliverable:* Reloading the page serves WASM from disk cache; **Download ZIP** exports all `.tex`, assets, and `.pdf`.

---

## 6. Visual Design System & Layout Specification (Solarized Light Flat / Brutalist)

### A. Design Tokens (CSS Custom Properties in `:root`)

Use the official Solarized Light palette with zero shadows and parameterized border thickness for easy live tweaking:

| Token | Value | Description |
| :--- | :--- | :--- |
| `--border-width` | `2px` | Master border thickness token (tweak to `1px`, `2px`, or `3px` globally) |
| `--border-radius` | `2px` | Master corner radius token (sharp/minimal corners) |
| `--border-ink` | `#073642` | Solarized Base02 — crisp structural border color |
| `--bg-app` | `#fdf6e3` | Solarized Base3 — main editor & canvas background |
| `--bg-panel` | `#eee8d5` | Solarized Base2 — activity bar, sidebar, top bar & status bar |
| `--bg-elevated` | `#fdf6e3` | Cards, active tabs, dropdowns |
| `--bg-hover` | `#e4decb` | Subtle warm hover state for file tree items |
| `--text-primary` | `#073642` | Solarized Base02 — high contrast crisp text |
| `--text-muted` | `#586e75` | Solarized Base01 — secondary labels, line numbers, timestamps |
| `--accent-compile` | `#859900` | Solarized Green — primary "Compile" button |
| `--accent-blue` | `#268bd2` | Solarized Blue — active tab indicator, peer cursors |
| `--accent-orange` | `#cb4b16` | Solarized Orange — Share/Invite button, active room badge |
| `--accent-yellow` | `#b58900` | Solarized Yellow — compiler warnings & loading state |
| `--accent-red` | `#dc322f` | Solarized Red — compilation errors & delete actions |
| `--font-ui` | `'Space Grotesk', system-ui, -apple-system, sans-serif` | UI typography |
| `--font-mono` | `'JetBrains Mono', 'Fira Code', monospace` | Editor & code typography |

### B. Flat Structural Styling Rules

1. **Zero Shadows:** **NEVER** use `box-shadow` anywhere in the stylesheet. Rely strictly on flat color blocking and `var(--border-width) solid var(--border-ink)` borders.
2. **Parameterized Borders:** Every structural divider, button, badge, and input **MUST** reference `var(--border-width) solid var(--border-ink)` so border weight can be tuned from a single variable.
3. **Tactile Flat States:** On button `:hover`, invert or shift background fill sharply (no gradients, no glow). On `:active`, apply subtle `scale(0.98)` or color darkening.

### C. VS Code-Inspired Viewport Layout (CSS Grid)

Lock viewport to `100vh` and `100vw` (`overflow: hidden` on `body`).

```text
+------------------------------------------------------------------------------+
| TOP HEADER BAR (height: 50px, bg: var(--bg-panel), border-bottom: var(--border-width))
| [APP LOGO] [ROOM: #x89a]  |  [Avatars: You, Ana, +2]  | [Compile] [Share] [ZIP]|
+----+------------------+----------------------------------+-------------------+
|ACT.| EXPLORER SIDEBAR | EDITOR GROUP                     | PDF PREVIEW PANE  |
|BAR | (width: 230px)   | (flex: 1)                        | (flex: 1)         |
|44px|                  +----------------------------------+                   |
|    | EXPLORER    [+]  | [main.tex x] [refs.bib]          | [Native <iframe>] |
|[F] | v PROJECT        |----------------------------------| (bg: #93a1a1)     |
|[S] |   # main.tex     | [CodeMirror 6 - Solarized Light] |                   |
|    |   # refs.bib     | (Gutter bg: #eee8d5, crisp lines)|                   |
|    |   @ fig1.png     |                                  |                   |
|    |                  +----------------------------------+                   |
|    |                  | PROBLEMS / OUTPUT DRAWER (32px -> 180px on toggle)   |
|    |                  | > [OK] main.pdf built in 720ms (0 errors, 1 warning) |
+----+------------------+----------------------------------+-------------------+
| BOTTOM STATUS BAR (height: 26px, bg: var(--accent-blue), color: #fdf6e3)     |
| [P2P: Connected (3 peers)] [WASM Engine: Ready (Cached)]   [Ln 42, Col 18]   |
+------------------------------------------------------------------------------+
```

### D. Component Details

1. **Top Header Bar:**
   - **Left:** Bold uppercase brand title in a boxed badge + current Room ID tag.
   - **Center:** Connected peers strip showing colored square/circular monogram badges (e.g., `JM`, `AL`) with `var(--border-width)` solid borders + live status dot (Green = online, Yellow = syncing).
   - **Right:** Flat high-contrast action buttons with `var(--border-width)` borders:
     - `COMPILE (Ctrl+Enter)` -> `bg: var(--accent-compile)`, `color: #fdf6e3`, bold.
     - `INVITE` -> `bg: var(--accent-orange)`, `color: #fdf6e3`.
     - `EXPORT .ZIP` -> `bg: var(--bg-elevated)`, `color: var(--text-primary)`.
2. **Left Activity Bar (`44px` wide) & Explorer Sidebar (`230px` wide):**
   - Mimics VS Code: vertical icon strip on the far left (Files icon, Room Settings/Info icon) that toggles sidebar visibility.
   - Explorer header has uppercase `EXPLORER` label and a boxed `[+ Upload]` button.
   - File rows (`height: 30px`): Active file uses `bg: var(--bg-app)`, `font-weight: 700`, and a `3px solid` left accent bar in `var(--accent-blue)`.
3. **Editor Tabs & CodeMirror Theme:**
   - Top of Editor Pane features VS Code-style file tabs with `var(--border-width)` borders; active tab merges seamlessly into `--bg-app`.
   - Configure CodeMirror 6 with a custom Solarized Light syntax theme matching `--bg-app` (`#fdf6e3`) background, `#93a1a1` comments, `#859900` keywords/commands (`\begin`, `\section`), `#268bd2` math/braces, and `#2aa198` strings.
   - Remote Yjs peer cursors should render with flat colored flags (Solarized orange, magenta, violet) and a `1px solid #073642` border.
4. **Bottom VS Code Status Bar (`26px` height):**
   - High-contrast full-width bar anchored at the bottom separated by a top `var(--border-width)` border, displaying: WebRTC connection state, peer count, WASM engine cache/compilation status, and active cursor line/column.
