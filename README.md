# Web LaTeX

**Collaborative Client-Side LaTeX Editor** — real-time LaTeX authoring and full `pdflatex` compilation running 100% in the browser, backed by ephemeral Cloudflare Durable Objects WebSocket rooms, offline IndexedDB persistence, full offline App Shell + WASM Service Worker caching, and Cloudflare R2 asset delivery.

[![Vite](https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![Vanilla JS](https://img.shields.io/badge/Vanilla_JS-ES2022+-F7DF1E?style=flat-square&logo=javascript&logoColor=073642)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
[![CodeMirror 6](https://img.shields.io/badge/CodeMirror-6-D30707?style=flat-square)](https://codemirror.net/)
[![Yjs + Durable Objects](https://img.shields.io/badge/Yjs_+_Cloudflare_DO-Realtime_CRDT-268BD2?style=flat-square)](https://yjs.dev/)
[![BusyTeX WASM](https://img.shields.io/badge/BusyTeX-WebAssembly-859900?style=flat-square&logo=webassembly&logoColor=white)](https://github.com/vadimkantorov/busytex)
[![Cloudflare Workers + R2](https://img.shields.io/badge/Cloudflare-Workers_%2B_R2-F38020?style=flat-square&logo=cloudflare&logoColor=white)](#architecture--deployment-on-cloudflare)
[![License: MIT](https://img.shields.io/badge/License-MIT-2AA198?style=flat-square)](./LICENSE)

**Live Demo:** [https://web-latex.joseramirezfuenzalida13.workers.dev](https://web-latex.joseramirezfuenzalida13.workers.dev)

---

## Core Features

- **Real-Time Collaboration & Hardened Relay (`CloudflareWsProvider` + `CollabRoom`)** — Powered by [Yjs](https://yjs.dev/) and `y-codemirror.next` with `#room-xxxxxxxx` hash routing and a landing frontpage to create, join, or revisit recent rooms. In production, rooms synchronize across devices over a Cloudflare Durable Object (`CollabRoom` using the WebSocket Hibernation API) with automatic `> 512 KiB` binary frame chunking, per-socket rate limiting (**120 msg/s** and **4 MiB/s** byte cap), `clientId` spoofing protection, explicit `1008`/`1009` close-code error surfacing, optional `ALLOWED_ORIGINS` origin allowlisting, and zero server-side database writes. Locally or offline, `y-webrtc` + `BroadcastChannel` seamlessly syncs same-browser tabs (plus optional custom `wss://` WebRTC signaling servers).
- **Collaborative Multi-File Workspace, Folder Tree & `.zip` Import/Export** — Create, upload, inline-rename, and delete project files (`.tex`, `.bib`, `.sty`, `.cls`, images, and binary assets) with a **2 MiB per-file** cap and **6 MiB total room quota** (`MAX_ROOM_TOTAL_BYTES`). Nested paths (e.g., `sections/intro.tex`) group under a collapsible folder tree in the Explorer sidebar. All text files are backed by collaborative `Y.Text` instances for live multi-cursor editing, while remote peers' active files appear as colored presence dots on editor tabs and Explorer rows. Upload/drop `.zip` archives to import multi-file projects, or export the entire workspace + latest compiled PDF into `project.zip` (lazy-loaded via `jszip`).
- **CodeMirror 6 Authoring + Find & Replace** — Custom LaTeX syntax highlighting, built-in **Find & Replace** (`Ctrl+F` / `Ctrl+H`) via `@codemirror/search`, preserved per-tab cursor/scroll state when switching auxiliary files, inline diagnostic gutter markers, and live theme reconfiguration without remounting the editor.
- **Classic LaTeX Templates Explorer** — Built-in gallery (available both on the landing frontpage and in the editor Activity Bar) with 7 classic ready-to-compile templates (**Academic Article**, **AMS Math Paper**, **Thesis / Report**, **Homework / Problem Set**, **Academic CV**, **Formal Letter**, and **16:9 Widescreen Slides**), category filters, search, one-click **Apply to Room**, or **New Room** creation.
- **DOI Citation Lookup & BibTeX Inserter** — Dedicated **Citations / DOI** sidebar connected directly to public CORS-enabled scholarly APIs (**Crossref REST API**, **DataCite REST API**, and **`doi.org`** BibTeX content negotiation — zero API keys required). Paste a DOI (or search by title/author), preview clean BibTeX, append deduplicated entries to any workspace `.bib` file (auto-creating `refs.bib` if needed), and insert `\cite{key}` directly at the editor cursor, alongside a live filterable list of all existing project `.bib` citations.
- **Offline IndexedDB Room Persistence & Cleanup** — `src/persistence.js` automatically saves each room's Yjs document state in IndexedDB (`web-latex-rooms`) with debounced snapshots, `Ctrl+S` immediate local flush, and flushes on tab hide/close so edits survive reloads and offline sessions. Removing a room from Recent Rooms (or evicting older rooms past the history cap) deletes its IndexedDB snapshot (`deletePersistedRoom`), and Settings provides a one-click **Clear Local Rooms** action (`clearAllPersistedRooms`).
- **100% Client-Side `pdflatex` + BibTeX (BusyTeX WASM)** — Runs precompiled BusyTeX (`busytex.wasm`) inside an isolated ES Module Web Worker (`src/worker.js`) over Emscripten's in-memory filesystem (`MEMFS`) with Transferable `Uint8Array` payloads. Triggered strictly on demand (**Compile** or `Ctrl+Enter`, never on keystroke), supporting:
  - `-file-line-error` flags for accurate multi-file `file:line` error reporting alongside classic TeX `! ` diagnostics.
  - Automatic multi-pass `pdflatex` reruns (up to 3 passes) to stabilize cross-references, TOCs, and citations.
  - Automatic BibTeX passes via BusyTeX's built-in `bibtex8` engine whenever `.bib` files and `\bibdata{...}` are detected, plus a helpful warning when `biblatex`/`biber` is detected (suggesting `backend=bibtex` or classic BibTeX).
  - Selectable root `.tex` compile target so multi-file projects can build any `.tex` file directly.
  - Structured `.log` parsing with inline CodeMirror diagnostic gutter markers and a collapsible Problems/Raw Log drawer.
  - Cancel and timeout protection (`45s` compile timeout applied strictly to compilation execution after WASM initialization completes).
- **Bundled TeX Live 2023 + Extra Packages** — Ships with `texlive-basic.data` plus an extra package archive (`texlive-extra.tar.gz`) supporting real-world academic and mathematical documents out of the box, including `microtype`, `tikz`, `pgf`, `tcolorbox`, `mathtools`, `babel-spanish` (`spanish.ldf`), `booktabs`, `enumitem`, and `xcolor`.
- **Native PDF Preview Toolbar, Live `Stale` Badge & Responsive Layout** — Displays compiled PDFs via browser-native `blob:` URLs with automatic `URL.revokeObjectURL()` cleanup, a live **`Stale`** badge whenever edits occur after the last successful build, a flat preview toolbar offering **Download PDF** and **Open PDF** (new-tab fallback for mobile browsers like iOS Safari and Android Chrome), a resizable split pane with persisted ratio, and a responsive mobile layout with Editor/PDF switching and a compact peer-count badge.
- **True Offline App Shell + WASM Service Worker Caching & Download Progress** — `public/sw.js` caches both the App Shell (`web-latex-shell-v1`: network-first HTML navigation + stale-while-revalidate production assets) and `/wasm/*` bundles (`web-latex-wasm-v2`: cache-first for same-origin and cross-origin CORS hosts such as Cloudflare R2) so the app reloads offline and the ~133 MB WebAssembly + TeX Live bundle downloads once per browser. Cold-start compilation coordinates with Service Worker activation and streams live download progress (percentage and byte counters) in the preview pane and status bar.
- **Solarized Light & Solarized Dark Flat / Brutalist UI (100% Offline Fonts)** — VS Code-inspired 3-pane CSS Grid workspace supporting both official **Solarized Light** and **Solarized Dark** themes with an **Auto / Light / Dark** switcher following `prefers-color-scheme` (backed by a synchronous no-flash inline boot script), persisted structural border weights (`--border-width`), strictly **zero `box-shadow`**, and **100% offline local/system font stacks** with zero external Google Fonts requests.

---

## Project Structure

Web LaTeX keeps a flat, framework-free ES module layout with clean boundaries between UI controllers, CRDT sync, IndexedDB persistence, Cloudflare Durable Objects relay, WASM compilation, caching, and export:

```text
web-latex/
├── index.html                  # Frontpage + 3-pane VS Code-inspired editor shell + no-flash theme boot
├── style.css                   # Solarized Light & Solarized Dark Flat / Brutalist CSS3 (zero box-shadow)
├── src/
│   ├── main.js                 # App entry point, room lifecycle, compile/export wiring, URL hash routing
│   ├── collaboration.js        # Y.Doc state, 6 MiB room quota, Y.Text multi-file sync, CloudflareWsProvider, activeFile awareness
│   ├── persistence.js          # Offline IndexedDB room snapshot persistence & cleanup (delete/list/clear)
│   ├── wasm-utils.js           # Shared WASM base URL normalization and Service Worker cache status helpers
│   ├── compiler-bridge.js      # Main-thread Web Worker manager, Blob URL lifecycle, cancel/timeout, progress & telemetry
│   ├── exporter.js             # Lazy-loaded JSZip workspace + compiled PDF bundler
│   ├── templates.js            # Curated classic LaTeX templates catalog & workspace applier
│   ├── citations.js            # Public DOI/title scholarly API lookup (Crossref/DataCite/doi.org) & BibTeX parser
│   ├── worker.js               # Isolated Web Worker running BusyTeX WASM, bibtex8, -file-line-error pdflatex, log parser
│   └── ui/
│       ├── citations.js        # Citations & DOI lookup sidebar controller + live project .bib browser
│       ├── drawer.js           # Collapsible Problems & Raw Log output drawer with jump-to-line
│       ├── editor.js           # CodeMirror 6, Find & Replace, Solarized Light/Dark themes, Yjs binding, peer dots
│       ├── explorer.js         # Folder-tree Explorer sidebar (create, upload/.zip import, inline rename, delete, peer dots)
│       ├── frontpage.js        # Landing frontpage, room creation/joining, Recent Rooms list & IndexedDB eviction
│       ├── layout.js           # Resizable split pane (persisted ratio) & responsive mobile Editor/PDF switcher
│       ├── settings.js         # Theme switcher (Auto/Light/Dark), identity, --border-width, SW cache & local room cleanup
│       ├── templates.js        # Frontpage & sidebar LaTeX Templates Explorer controller
│       └── utils.js            # Shared file-type helpers, clipboard, localStorage wrappers, and dismissible toasts
├── worker/
│   └── index.js                # Cloudflare Worker (security headers + static assets) & CollabRoom Durable Object
├── public/
│   ├── sw.js                   # Offline Service Worker (web-latex-shell-v1 App Shell + web-latex-wasm-v2 WASM cache)
│   ├── _headers                # Cloudflare static asset cache (/assets/*, /wasm/*) & security headers
│   └── wasm/                   # Local WASM + TeX Live assets (gitignored; .gitkeep tracked)
├── scripts/
│   ├── test-unit.mjs           # Zero-dependency Node built-in unit test suite (node --test)
│   ├── test-latex-fixtures.mjs # Automated 10-fixture headless WASM pdflatex + BibTeX integration test suite
│   └── upload-wasm-r2.mjs      # Cloudflare R2 uploader for public/wasm/* with MIME & revalidating cache headers
├── .github/workflows/
│   └── ci.yml                  # GitHub Actions CI (npm ci, syntax check, unit tests, production build, dist check)
├── latex-test-files/           # 7 real-world Algebraic Geometry chapters (.tex test fixtures)
├── .env.example                # Documented Vite build-time environment variable template
├── DEPLOY.md                   # Step-by-step Cloudflare Workers + Durable Objects + R2 deployment guide
├── SPEC.md                     # Original MVP architectural specification (historical reference)
├── LICENSE                     # MIT License
├── vite.config.js              # Vite config (vendor manualChunks splitting; strips dist/wasm when remote)
├── wrangler.jsonc              # Cloudflare Workers + CollabRoom Durable Object + static assets config
└── r2-cors.json                # CORS policy for Cloudflare R2 WASM hosting
```

---

## Quick Start (Local Development)

### Prerequisites

- **Node.js 20+** (Node 18+ minimum) and `npm`

### Install & Run

```bash
git clone https://github.com/0xfrijolito/web-latex.git
cd web-latex
npm install
npm run dev
```

Available npm scripts:

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Build the production bundle into `dist/` (with vendor chunk splitting) |
| `npm run preview` | Preview the production build locally |
| `npm run check` | Syntax-check all JS/MJS source, worker, Service Worker, and script files via `node --check` |
| `npm test` | Run the Node.js built-in unit test suite (`scripts/test-unit.mjs`) |
| `npm run test:fixtures` | Run the headless WASM `pdflatex` + BibTeX fixture suite (`scripts/test-latex-fixtures.mjs`) |
| `npm run deploy` | Deploy the Worker, static assets, and `CollabRoom` Durable Object via `npx wrangler deploy` |
| `npm run upload:wasm` | Upload `public/wasm/*` assets to Cloudflare R2 (`npm run upload:wasm -- --bucket <name>`) |

### About `public/wasm/*` Assets

To keep the Git repository lightweight, the 5 precompiled WebAssembly and TeX Live files (~133 MB total) in `public/wasm/` are gitignored (only `public/wasm/.gitkeep` is tracked):

- `busytex.js`
- `busytex.wasm`
- `texlive-basic.js`
- `texlive-basic.data`
- `texlive-extra.tar.gz`

You have two options when running locally:

1. **Remote WASM host (fastest setup):** Copy `.env.example` to `.env.local` and set `VITE_WASM_BASE_URL` to a hosted Cloudflare R2 `/wasm/` URL with CORS enabled:
   ```bash
   echo "VITE_WASM_BASE_URL=https://<your-r2-domain>/wasm/" > .env.local
   ```
2. **Fully offline local assets:** Place the 5 files inside `public/wasm/` and leave `VITE_WASM_BASE_URL` unset (defaults to `./wasm/`). Local builds (`npm run build`) preserve `dist/wasm/` so `npm run preview` works completely offline.

---

## Environment Variables

### Frontend Build-Time Variables (Vite)

Configure build-time Vite environment variables in `.env.local` (see [`.env.example`](./.env.example)) or your CI/Cloudflare build settings:

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `VITE_WASM_BASE_URL` | No | `./wasm/` | Base URL serving the 5 BusyTeX / TeX Live assets (e.g., `https://<your-r2-domain>/wasm/`). When set to an `http(s)://` URL, `vite.config.js` automatically excludes `dist/wasm/` from production builds. |
| `VITE_WS_BASE_URL` | No | Auto same-origin `wss://<host>` on non-localhost; disabled on `localhost` | Base WebSocket URL for the Cloudflare Durable Object `CollabRoom` endpoint (`/ws/<roomId>`). Can also be overridden per-session with `?ws=wss://...` or disabled with `?ws=0`. |
| `VITE_SIGNALING_URL` | No | *(empty)* | Optional comma-separated `wss://` WebRTC signaling server URL(s) for `y-webrtc` cross-device fallback. When unset, `y-webrtc` uses `BroadcastChannel` for instant same-browser tab sync with zero failing WebSocket retries. Can also be set via `?signaling=wss://...`. |

### Cloudflare Worker Runtime Variables (`worker/index.js`)

Configure optional runtime variables in `wrangler.jsonc` (`vars`) or Cloudflare Worker secrets/settings:

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `ALLOWED_ORIGINS` | No | *(empty — allow all origins)* | Optional comma-separated allowlist of exact `Origin` headers permitted to open `/ws/<roomId>` WebSocket connections (e.g., `https://latex.example.com,https://staging.example.com`). Requests from non-matching origins receive `403 Forbidden`. |

---

## Testing

### Syntax Check & Unit Tests (Fast, Zero Dependencies)

Run syntax verification and the Node.js built-in unit test suite (requires no WASM binaries or network access):

```bash
npm run check
npm test
```

Unit tests cover:
- `parseLatexLog` (`src/worker.js`) — TeX `! ` errors, `-file-line-error` diagnostics (`.tex`, `.sty`, `.cls`, `.bib`, `.def`, `.clo`), LaTeX/package/box warnings, missing package extraction, `needsRerun` detection, and nested file stack tracking.
- `exportProjectZip` (`src/exporter.js`) — path traversal sanitization, `main.tex` precedence, binary file integrity, and compiled PDF bundling.
- `src/collaboration.js` — `normalizeRoomInput`, `parseRoomIdFromHash`, `normalizeFileName`, `validateFileEntry` (2 MiB per-file and 6 MiB room total limits), `Y.Text`-backed multi-file helpers, active-file awareness, and `CloudflareWsProvider` `> 512 KiB` frame chunking, caps, error events, and out-of-order reassembly.
- `src/persistence.js`, `src/compiler-bridge.js`, and `worker/index.js` — IndexedDB persistence & cleanup, init-vs-compile timeout & cancellation behavior, origin validation, security headers, `clientId` spoofing protection, and Durable Object WebSocket message + byte rate limiting.

### End-to-End WASM `pdflatex` Fixture Tests

The repository includes an automated 10-fixture end-to-end test suite that exercises the real `src/worker.js` message protocol (`INIT`, `COMPILE`, `STATUS`, `RESULT`) directly against local `public/wasm/*` assets with zero network calls:

```bash
npm run test:fixtures
```

What it verifies:

1. **Starter document** — Compiles `DEFAULT_STARTER_LATEX` from `src/collaboration.js` and validates `%PDF-` / `%%EOF` framing.
2. **7 Algebraic Geometry chapters (`latex-test-files/`)** — Compiles `capitulo_13_curvas_algebraicas_planas.tex` through `capitulo_19_grupo_fundamental.tex` (heavy multi-page Spanish mathematical LaTeX using `microtype`, `tikz`, `tcolorbox`, `mathtools`, `babel-spanish`, `booktabs`, `enumitem`) and verifies 0 errors, 0 missing packages, and valid PDF output.
3. **Multi-file + BibTeX + PNG project** — Compiles `main.tex` referencing `\input{sections/intro.tex}`, `\includegraphics{fig.png}` (inline binary PNG), and `\bibliography{refs}` (`refs.bib` + `\cite{knuth1984}`) across `pdflatex` + `bibtex8` passes and verifies 0 errors, no BibTeX/undefined-citation failures, and valid PDF output.
4. **Negative syntax test** — Compiles an intentionally broken `.tex` document and asserts structured `errorType: 'USER_SYNTAX'`, `pdfBytes: null`, and parsed error diagnostics.

*(Requires the 5 compiler assets in `public/wasm/`.)*

---

## Architecture & Deployment on Cloudflare

For a complete step-by-step deployment walkthrough (including custom domains and R2 CORS setup), see [`DEPLOY.md`](./DEPLOY.md).

### Production Stack

Web LaTeX runs on **Cloudflare Workers + Durable Objects (`CollabRoom`) + Cloudflare R2**:

1. **Cloudflare Workers Static Assets (`wrangler.jsonc`, `worker/index.js`)** — Serves the lightweight frontend bundle (`dist/`, `< 1 MB`, cleanly split across `codemirror`, `yjs-collab`, and `jszip` vendor chunks) via `env.ASSETS` with security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Strict-Transport-Security`) and cache rules from `public/_headers`.
2. **Cloudflare Durable Objects (`worker/index.js` — `CollabRoom`)** — Handles real-time Yjs room synchronization over `/ws/<roomId>` using the **WebSocket Hibernation API** (plus a `/api/collab-health` probe). Rooms are ephemeral relays with zero server-side database writes; document state lives in connected peers' Yjs documents (and locally in IndexedDB), protected by `> 512 KiB` binary frame chunking (`WS_MSG_CHUNK`), per-socket message (120/s) + byte (4 MiB/s) rate limits, `clientId` spoofing prevention, 6 MiB room quotas, and optional `ALLOWED_ORIGINS` enforcement.
3. **Cloudflare R2** — Hosts the ~133 MB BusyTeX WASM and TeX Live bundles with zero egress fees, CORS enabled (`r2-cors.json`), and `Cache-Control: public, max-age=86400, stale-while-revalidate=604800` so unhashed binaries can be updated cleanly while `public/sw.js` caches them locally in `CacheStorage` (`web-latex-wasm-v2`).
4. **Offline App Shell & Local Fallback (`public/sw.js` + `BroadcastChannel` + `y-webrtc` + IndexedDB)** — Caches the App Shell (`web-latex-shell-v1`) and WASM assets (`web-latex-wasm-v2`) for true offline reloads, while `BroadcastChannel` + `y-webrtc` + IndexedDB keep local development (`npm run dev`), offline editing, and same-browser tabs synchronized out of the box.

### Deploying to Cloudflare

1. **Upload WASM assets to R2** (supports `--dry-run`):
   ```bash
   npm run upload:wasm -- --bucket <your-r2-bucket>
   ```
   Apply `r2-cors.json` to your R2 bucket so browsers and the Service Worker can fetch `/wasm/*` cross-origin.

2. **Build the frontend** pointing at your R2 public domain (this strips `dist/wasm/` automatically):
   ```bash
   VITE_WASM_BASE_URL=https://<your-r2-domain>/wasm/ npm run build
   ```

3. **Deploy the Worker, static assets, and `CollabRoom` Durable Object** (runs `npx wrangler deploy`, so no global Wrangler install is required):
   ```bash
   npm run deploy
   ```

---

## Extensibility Hooks

Core modules expose clean extension boundaries for future enhancements (see also the original MVP spec in [`SPEC.md`](./SPEC.md)):

- **Dynamic TeX Package CDN Resolution** — `resolveMissingPackageHook()` in `src/worker.js` intercepts missing `.sty`/`.cls` lookups (`ENOENT` in `MEMFS`) so packages can be fetched on demand from Cloudflare R2 via a TeX Live `ls-R` index and cached in IndexedDB.
- **Pluggable Collaboration Transport** — `initCollaboration()` in `src/collaboration.js` accepts a custom `providerFactory` so alternative Yjs transports or authenticated persistence adapters can be swapped in without modifying CodeMirror or the compiler.
- **Structured Compilation Telemetry** — `src/compiler-bridge.js` emits standardized `CompilerTelemetryEvent` payloads (`{ status: 'success' | 'error', durationMs, missingPackages, errorType: 'USER_SYNTAX' | 'SYSTEM_WASM' | 'NETWORK' | null }`) separating user LaTeX syntax errors from system or network failures.

---

## License

Released under the [MIT License](./LICENSE).
