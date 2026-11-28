# Web LaTeX

**Collaborative Client-Side LaTeX Editor** — real-time LaTeX authoring and full `pdflatex` compilation running 100% in the browser, backed by ephemeral Cloudflare Durable Objects WebSocket rooms and Cloudflare R2 WASM asset delivery.

[![Vite](https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![Vanilla JS](https://img.shields.io/badge/Vanilla_JS-ES2022+-F7DF1E?style=flat-square&logo=javascript&logoColor=073642)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
[![CodeMirror 6](https://img.shields.io/badge/CodeMirror-6-D30707?style=flat-square)](https://codemirror.net/)
[![Yjs + Durable Objects](https://img.shields.io/badge/Yjs_+_Cloudflare_DO-Realtime_CRDT-268BD2?style=flat-square)](https://yjs.dev/)
[![BusyTeX WASM](https://img.shields.io/badge/BusyTeX-WebAssembly-859900?style=flat-square&logo=webassembly&logoColor=white)](https://github.com/vadimkantorov/busytex)
[![Cloudflare Workers + R2](https://img.shields.io/badge/Cloudflare-Workers_%2B_R2-F38020?style=flat-square&logo=cloudflare&logoColor=white)](#deployment-on-cloudflare)

**Live Demo:** [https://web-latex.joseramirezfuenzalida13.workers.dev](https://web-latex.joseramirezfuenzalida13.workers.dev)

---

## Core Features

- **Real-Time Collaboration (Cloudflare Durable Objects + Local P2P Fallback)** — Powered by [Yjs](https://yjs.dev/) and `y-codemirror.next` with `#room-xxxxxxxx` hash routing and a landing frontpage to create or join rooms. In production, rooms synchronize across devices via `CloudflareWsProvider` over a Cloudflare Durable Object (`CollabRoom` using the WebSocket Hibernation API) with automatic `> 512 KiB` binary frame chunking and zero server-side database writes. Locally or offline, `y-webrtc` + `BroadcastChannel` seamlessly syncs same-browser tabs (and optional custom `wss://` WebRTC signaling servers).
- **100% Client-Side `pdflatex` (BusyTeX WASM)** — Runs precompiled BusyTeX (`busytex.wasm`) inside an isolated ES Module Web Worker (`src/worker.js`) over Emscripten's in-memory filesystem (`MEMFS`) with Transferable `Uint8Array` payloads. Triggered strictly on demand (**Compile** or `Ctrl+Enter`, never on keystroke) with automatic multi-pass reruns and structured `main.log` diagnostics.
- **Bundled TeX Live 2023 + Extra Packages** — Ships with `texlive-basic.data` plus an extra package archive (`texlive-extra.tar.gz`) supporting real-world academic and mathematical documents out of the box, including `microtype`, `tikz`, `pgf`, `tcolorbox`, `mathtools`, `babel-spanish` (`spanish.ldf`), `booktabs`, `enumitem`, and `xcolor`.
- **Native `<iframe>` PDF Preview** — Displays compiled PDFs directly through browser-native `blob:` URLs with zero PDF.js overhead and automatic `URL.revokeObjectURL()` cleanup on every rebuild.
- **Offline Service Worker Caching** — `public/sw.js` intercepts `/wasm/*` GET requests (both same-origin and cross-origin CORS hosts such as Cloudflare R2) with a cache-first `CacheStorage` (`web-latex-wasm-v1`) strategy so the ~133 MB WebAssembly + TeX Live bundle downloads once per browser.
- **One-Click `.zip` Export** — Bundles all synchronized workspace files (`.tex`, `.bib`, images up to 2 MB per binary asset) alongside the latest compiled `main.pdf` into `project.zip` using `jszip`.
- **Solarized Light Flat / Brutalist UI** — VS Code-inspired 3-pane CSS Grid workspace (Activity Bar, Explorer Sidebar, CodeMirror 6 Editor + collapsible Problems/Output Drawer, PDF Preview Pane, and Bottom Status Bar) built in pure CSS3 with parameterized structural borders (`--border-width`, `--border-ink`) and strictly **zero `box-shadow`**.

---

## Project Structure

Web LaTeX keeps a flat, framework-free ES module layout with clean boundaries between UI, CRDT sync, Cloudflare Durable Objects relay, WASM compilation, caching, and export:

```text
web-latex/
├── index.html                  # Frontpage + 3-pane VS Code-inspired editor shell
├── style.css                   # Solarized Light Flat / Brutalist CSS3 (zero box-shadow)
├── src/
│   ├── main.js                 # App entry point, UI bindings, CodeMirror 6 setup, room routing
│   ├── collaboration.js        # Y.Doc state, CloudflareWsProvider, y-webrtc/BroadcastChannel fallback, peer awareness
│   ├── compiler-bridge.js      # Main-thread Web Worker manager, Blob URL lifecycle, telemetry
│   ├── exporter.js             # JSZip workspace + compiled PDF bundler
│   └── worker.js               # Isolated Web Worker running BusyTeX WASM + Emscripten MEMFS
├── worker/
│   └── index.js                # Cloudflare Worker entrypoint + CollabRoom Durable Object (WebSocket Hibernation API)
├── public/
│   ├── sw.js                   # Cache-first Service Worker for /wasm/* (same & cross-origin)
│   ├── _headers                # Cloudflare static asset cache & security headers
│   └── wasm/                   # Local WASM + TeX Live assets (gitignored; .gitkeep tracked)
├── scripts/
│   ├── test-unit.mjs           # Zero-dependency Node built-in unit test suite (node --test)
│   ├── test-latex-fixtures.mjs # Automated 9-fixture headless WASM pdflatex integration test suite
│   └── upload-wasm-r2.mjs      # Cloudflare R2 uploader for public/wasm/* with MIME & cache headers
├── .github/workflows/
│   └── ci.yml                  # GitHub Actions CI (npm ci, unit tests, production build)
├── latex-test-files/           # 7 real-world Algebraic Geometry chapters (.tex + reference .pdf)
├── vite.config.js              # Vite config (strips dist/wasm when VITE_WASM_BASE_URL is remote)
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
| `npm run build` | Build the production bundle into `dist/` |
| `npm run preview` | Preview the production build locally |

### About `public/wasm/*` Assets

To keep the Git repository lightweight, the 5 precompiled WebAssembly and TeX Live files (~133 MB total) in `public/wasm/` are gitignored (only `public/wasm/.gitkeep` is tracked):

- `busytex.js`
- `busytex.wasm`
- `texlive-basic.js`
- `texlive-basic.data`
- `texlive-extra.tar.gz`

You have two options when running locally:

1. **Remote WASM host (fastest setup):** Create a `.env.local` file and set `VITE_WASM_BASE_URL` to a hosted Cloudflare R2 `/wasm/` URL with CORS enabled:
   ```bash
   echo "VITE_WASM_BASE_URL=https://<your-r2-domain>/wasm/" > .env.local
   ```
2. **Fully offline local assets:** Place the 5 files inside `public/wasm/` and leave `VITE_WASM_BASE_URL` unset (defaults to `./wasm/`). Local builds (`npm run build`) preserve `dist/wasm/` so `npm run preview` works completely offline.

---

## Environment Variables

Configure build-time Vite environment variables in `.env.local` (for local development) or your CI/Cloudflare build settings:

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `VITE_WASM_BASE_URL` | No | `./wasm/` | Base URL serving the 5 BusyTeX / TeX Live assets (e.g., `https://<your-r2-domain>/wasm/`). When set to an `http(s)://` URL, `vite.config.js` automatically excludes `dist/wasm/` from production builds. |
| `VITE_WS_BASE_URL` | No | Auto same-origin `wss://<host>` on non-localhost; disabled on `localhost` | Base WebSocket URL for the Cloudflare Durable Object `CollabRoom` endpoint (`/ws/<roomId>`). Can also be overridden per-session with `?ws=wss://...` or disabled with `?ws=0`. |
| `VITE_SIGNALING_URL` | No | *(empty)* | Optional comma-separated `wss://` WebRTC signaling server URL(s) for `y-webrtc` cross-device fallback. When unset, `y-webrtc` uses `BroadcastChannel` for instant same-browser tab sync with zero failing WebSocket retries. Can also be set via `?signaling=wss://...`. |

---

## Testing

### Unit Tests (Fast, Zero Dependencies)

Run the Node.js built-in unit test suite (requires no WASM binaries or network access):

```bash
node --test scripts/test-unit.mjs
```

Covers:
- `parseLatexLog` (`src/worker.js`) — TeX `! ` errors, file-line-error diagnostics, LaTeX/package/box warnings, missing package extraction, `needsRerun` detection, and nested file stack tracking.
- `exportProjectZip` (`src/exporter.js`) — path traversal sanitization, `main.tex` precedence, binary file integrity, and compiled `main.pdf` bundling.
- `src/collaboration.js` — `normalizeRoomInput`, `parseRoomIdFromHash`, `normalizeFileName`, `validateFileEntry`, and `CloudflareWsProvider` `> 512 KiB` frame chunking and reassembly.

### End-to-End WASM `pdflatex` Fixture Tests

The repository also includes an automated 9-fixture end-to-end test suite that exercises the real `src/worker.js` message protocol (`INIT`, `COMPILE`, `STATUS`, `RESULT`) directly against local `public/wasm/*` assets with zero network calls:

```bash
node scripts/test-latex-fixtures.mjs
```

What it verifies:

1. **Starter document** — Compiles `DEFAULT_STARTER_LATEX` from `src/collaboration.js` and validates `%PDF-` / `%%EOF` framing.
2. **7 Algebraic Geometry chapters (`latex-test-files/`)** — Compiles `capitulo_13_curvas_algebraicas_planas.tex` through `capitulo_19_grupo_fundamental.tex` (heavy multi-page Spanish mathematical LaTeX using `microtype`, `tikz`, `tcolorbox`, `mathtools`, `babel-spanish`, `booktabs`, `enumitem`) and verifies 0 errors, 0 missing packages, and valid PDF output.
3. **Negative syntax test** — Compiles an intentionally broken `.tex` document and asserts structured `errorType: 'USER_SYNTAX'`, `pdfBytes: null`, and parsed error diagnostics.

*(Requires the 5 compiler assets in `public/wasm/`.)*

---

## Architecture & Deployment on Cloudflare

### Production Stack

Web LaTeX runs on **Cloudflare Workers + Durable Objects (`CollabRoom`) + Cloudflare R2**:

1. **Cloudflare Workers Static Assets (`wrangler.jsonc`)** — Serves the lightweight frontend bundle (`dist/`, `< 1 MB`) via `env.ASSETS` with cache and security headers from `public/_headers`.
2. **Cloudflare Durable Objects (`worker/index.js` — `CollabRoom`)** — Handles real-time Yjs room synchronization over `/ws/<roomId>` using the **WebSocket Hibernation API** (plus a `/api/collab-health` probe). Rooms are ephemeral relays with zero server-side database writes; document state lives in connected peers' Yjs documents, with automatic `> 512 KiB` binary frame chunking (`WS_MSG_CHUNK`) to stay safely under Cloudflare's 1 MiB WebSocket frame limit.
3. **Cloudflare R2** — Hosts the ~133 MB BusyTeX WASM and TeX Live bundles with zero egress fees, CORS enabled (`r2-cors.json`), and immutable caching (`public/sw.js` caches them locally in `CacheStorage`).
4. **Local / Offline Fallback (`BroadcastChannel` + `y-webrtc`)** — Runs alongside or without the Durable Object WebSocket so local development (`npm run dev`) and same-browser tabs synchronize out of the box.

### Deploying to Cloudflare

1. **Upload WASM assets to R2** (supports `--dry-run`):
   ```bash
   node scripts/upload-wasm-r2.mjs --bucket <your-r2-bucket>
   ```
   Apply `r2-cors.json` to your R2 bucket so browsers and the Service Worker can fetch `/wasm/*` cross-origin.

2. **Build the frontend** pointing at your R2 public domain (this strips `dist/wasm/` automatically):
   ```bash
   VITE_WASM_BASE_URL=https://<your-r2-domain>/wasm/ npm run build
   ```

3. **Deploy the Worker, static assets, and `CollabRoom` Durable Object**:
   ```bash
   npx wrangler deploy
   ```

---

## Extensibility Hooks

Core modules expose clean extension boundaries for future enhancements:

- **Dynamic TeX Package CDN Resolution** — `resolveMissingPackageHook()` in `src/worker.js` intercepts missing `.sty`/`.cls` lookups (`ENOENT` in `MEMFS`) so packages can be fetched on demand from Cloudflare R2 via a TeX Live `ls-R` index and cached in IndexedDB.
- **Pluggable Collaboration Transport** — `initCollaboration()` in `src/collaboration.js` accepts a custom `providerFactory` so alternative Yjs transports or authenticated persistence adapters can be swapped in without modifying CodeMirror or the compiler.
- **Structured Compilation Telemetry** — `src/compiler-bridge.js` emits standardized `CompilerTelemetryEvent` payloads (`{ status: 'success' | 'error', durationMs, missingPackages, errorType: 'USER_SYNTAX' | 'SYSTEM_WASM' | 'NETWORK' | null }`) separating user LaTeX syntax errors from system or network failures.
