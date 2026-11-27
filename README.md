# Web LaTeX

**Collaborative Client-Side LaTeX Editor** — real-time peer-to-peer LaTeX authoring and full `pdflatex` compilation running 100% in the browser with zero backend servers.

[![Vite](https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![Vanilla JS](https://img.shields.io/badge/Vanilla_JS-ES2022+-F7DF1E?style=flat-square&logo=javascript&logoColor=073642)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
[![CodeMirror 6](https://img.shields.io/badge/CodeMirror-6-D30707?style=flat-square)](https://codemirror.net/)
[![Yjs + WebRTC](https://img.shields.io/badge/Yjs_+_WebRTC-P2P_CRDT-268BD2?style=flat-square)](https://yjs.dev/)
[![BusyTeX WASM](https://img.shields.io/badge/BusyTeX-WebAssembly-859900?style=flat-square&logo=webassembly&logoColor=white)](https://github.com/vadimkantorov/busytex)
[![Zero Backend](https://img.shields.io/badge/Backend-Zero-CB4B16?style=flat-square)](#architecture--roadmap-hooks)

**Live Demo:** [https://web-latex.joseramirezfuenzalida13.workers.dev](https://web-latex.joseramirezfuenzalida13.workers.dev)

---

## Core Features

- **Real-Time P2P Collaboration** — Powered by [Yjs](https://yjs.dev/), `y-webrtc`, and `y-codemirror.next` with `#room-xxxxxxxx` hash routing and a landing frontpage to create or join rooms. Synchronizes `main.tex`, shared project files (`ydoc.getMap('files')`, up to 2 MB per binary asset), live collaborator avatars, and remote cursors across tabs via `BroadcastChannel` out of the box (and across devices when configured with a `wss://` signaling endpoint).
- **100% Client-Side `pdflatex` (BusyTeX WASM)** — Runs precompiled BusyTeX (`busytex.wasm`) inside an isolated ES Module Web Worker (`src/worker.js`) over Emscripten's in-memory filesystem (`MEMFS`) with Transferable `Uint8Array` payloads. Triggered strictly on demand (**Compile** or `Ctrl+Enter`, never on keystroke) with automatic multi-pass reruns and structured `main.log` diagnostics.
- **Bundled TeX Live 2023 + Extra Packages** — Ships with `texlive-basic.data` plus an extra package archive (`texlive-extra.tar.gz`) supporting real-world academic and mathematical documents out of the box, including `microtype`, `tikz`, `pgf`, `tcolorbox`, `mathtools`, `babel-spanish` (`spanish.ldf`), `booktabs`, `enumitem`, and `xcolor`.
- **Native `<iframe>` PDF Preview** — Displays compiled PDFs directly through browser-native `blob:` URLs with zero PDF.js overhead and automatic `URL.revokeObjectURL()` cleanup on every rebuild.
- **Offline Service Worker Caching** — `public/sw.js` intercepts `/wasm/*` GET requests (both same-origin and cross-origin CORS hosts such as Cloudflare R2) with a cache-first `CacheStorage` (`web-latex-wasm-v1`) strategy so the ~133 MB WebAssembly + TeX Live bundle downloads once per browser.
- **One-Click `.zip` Export** — Bundles all synchronized workspace files (`.tex`, `.bib`, images) alongside the latest compiled `main.pdf` into `project.zip` using `jszip`.
- **Solarized Light Flat / Brutalist UI** — VS Code-inspired 3-pane CSS Grid workspace (Activity Bar, Explorer Sidebar, CodeMirror 6 Editor + collapsible Problems/Output Drawer, PDF Preview Pane, and Bottom Status Bar) built in pure CSS3 with parameterized structural borders (`--border-width`, `--border-ink`) and strictly **zero `box-shadow`**.

---

## Project Structure

Web LaTeX keeps a flat, framework-free ES module layout with clean boundaries between UI, CRDT sync, WASM compilation, caching, and export (see [`SPEC.md`](./SPEC.md)):

```text
web-latex/
├── index.html                  # Frontpage + 3-pane VS Code-inspired editor shell
├── style.css                   # Solarized Light Flat / Brutalist CSS3 (zero box-shadow)
├── src/
│   ├── main.js                 # App entry point, UI bindings, CodeMirror 6 setup, room routing
│   ├── collaboration.js        # Y.Doc state, y-webrtc / BroadcastChannel sync, peer awareness
│   ├── compiler-bridge.js      # Main-thread Web Worker manager, Blob URL lifecycle, telemetry
│   ├── exporter.js             # JSZip workspace + compiled PDF bundler
│   └── worker.js               # Isolated Web Worker running BusyTeX WASM + Emscripten MEMFS
├── public/
│   ├── sw.js                   # Cache-first Service Worker for /wasm/* (same & cross-origin)
│   ├── _headers                # Cloudflare Pages/Workers cache & security headers
│   └── wasm/                   # Local WASM + TeX Live assets (gitignored; .gitkeep tracked)
├── scripts/
│   ├── test-latex-fixtures.mjs # Automated 9-fixture headless WASM pdflatex test suite
│   └── upload-wasm-r2.mjs      # Cloudflare R2 uploader for public/wasm/* with MIME & cache headers
├── latex-test-files/           # 7 real-world Algebraic Geometry chapters (.tex + reference .pdf)
├── vite.config.js              # Vite config (strips dist/wasm when VITE_WASM_BASE_URL is remote)
├── wrangler.jsonc              # Cloudflare Workers static asset configuration
├── r2-cors.json                # CORS policy for Cloudflare R2 WASM hosting
├── .env.example                # Environment variable reference (VITE_WASM_BASE_URL, VITE_SIGNALING_URL)
├── DEPLOY.md                   # Step-by-step Cloudflare Pages/Workers + R2 deployment guide
└── SPEC.md                     # Architectural & visual design specification
```

---

## Quick Start (Local Development)

### Prerequisites

- **Node.js 18+** and `npm`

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

### About `public/wasm/*` Assets & Environment Variables

To keep the Git repository lightweight, the 5 precompiled WebAssembly and TeX Live files (~133 MB total) in `public/wasm/` are gitignored (only `public/wasm/.gitkeep` is tracked):

- `busytex.js`
- `busytex.wasm`
- `texlive-basic.js`
- `texlive-basic.data`
- `texlive-extra.tar.gz`

You have two options when running locally:

1. **Remote WASM host (fastest setup):** Copy `.env.example` to `.env.local` and set `VITE_WASM_BASE_URL` to a hosted Cloudflare R2 `/wasm/` URL with CORS enabled:
   ```bash
   cp .env.example .env.local
   # VITE_WASM_BASE_URL=https://<your-r2-domain>/wasm/
   ```
2. **Fully offline local assets:** Place the 5 files inside `public/wasm/` and leave `VITE_WASM_BASE_URL` unset (defaults to `./wasm/`). Local builds (`npm run build`) preserve `dist/wasm/` so `npm run preview` works completely offline.

> **Optional P2P Signaling:** By default, `VITE_SIGNALING_URL` is unset so same-browser tabs synchronize instantly via `BroadcastChannel` with zero failing WebSocket retries. For cross-device WebRTC sync, provide one or more comma-separated `wss://` signaling servers via `VITE_SIGNALING_URL` or append `?signaling=wss://...` to the room URL.

---

## Testing

The repository includes an automated 9-fixture end-to-end test suite that exercises the real `src/worker.js` message protocol (`INIT`, `COMPILE`, `STATUS`, `RESULT`) directly against local `public/wasm/*` assets with zero network calls:

```bash
node scripts/test-latex-fixtures.mjs
```

What it verifies:

1. **Starter document** — Compiles `DEFAULT_STARTER_LATEX` from `src/collaboration.js` and validates `%PDF-` / `%%EOF` framing.
2. **7 Algebraic Geometry chapters (`latex-test-files/`)** — Compiles `capitulo_13_curvas_algebraicas_planas.tex` through `capitulo_19_grupo_fundamental.tex` (heavy multi-page Spanish mathematical LaTeX using `microtype`, `tikz`, `tcolorbox`, `mathtools`, `babel-spanish`, `booktabs`, `enumitem`) and verifies 0 errors, 0 missing packages, and valid PDF output.
3. **Negative syntax test** — Compiles an intentionally broken `.tex` document and asserts structured `errorType: 'USER_SYNTAX'`, `pdfBytes: null`, and parsed error diagnostics.

*(Requires the 5 compiler assets in `public/wasm/`.)*

---

## Deployment ($0/mo on Cloudflare)

Web LaTeX is designed for **$0/month** production hosting using **Cloudflare Workers / Pages** for the static frontend (`< 1 MB`) and **Cloudflare R2** for zero-egress WASM binary delivery:

- `scripts/upload-wasm-r2.mjs` uploads the 5 `public/wasm/*` assets to an R2 bucket with exact MIME types and `Cache-Control: public, max-age=31536000, immutable` headers (`--dry-run` supported).
- `r2-cors.json` provides the ready-to-paste R2 CORS policy allowing cross-origin `GET`/`HEAD` fetches from the browser and Service Worker.
- `vite.config.js` automatically strips `dist/wasm/` whenever `VITE_WASM_BASE_URL` is an `http://` or `https://` URL, keeping `dist/` well under Cloudflare's 25 MiB per-file limit.
- `wrangler.jsonc` and `public/_headers` configure static asset serving and cache/security headers.

See [`DEPLOY.md`](./DEPLOY.md) for the complete step-by-step deployment walkthrough (including custom domain setup without code changes).

---

## Architecture & Roadmap Hooks

While the MVP is 100% client-side, the core modules expose clean extension boundaries for future phases (detailed in [`SPEC.md`](./SPEC.md)):

- **Phase 2 — Dynamic TeX Package CDN Resolution:** `resolveMissingPackageHook()` in `src/worker.js` is structured to intercept missing `.sty`/`.cls` lookups (`ENOENT` in `MEMFS`), fetch packages on demand from Cloudflare R2 via a TeX Live `ls-R` index, and cache them in IndexedDB.
- **Phase 3 — Cloud Persistence & Auth Adapter:** `src/collaboration.js` keeps `Y.Doc` initialization decoupled from the transport layer so a `y-websocket` provider (backed by PostgreSQL/S3 with team RBAC) can run alongside or replace `y-webrtc` without modifying CodeMirror or the compiler.
- **Phase 4 — Structured Compilation Telemetry:** `src/compiler-bridge.js` already emits standardized `CompilerTelemetryEvent` payloads (`{ status: 'success' | 'error', durationMs, missingPackages, errorType: 'USER_SYNTAX' | 'SYSTEM_WASM' | 'NETWORK' | null }`) to cleanly separate user LaTeX syntax errors from system or dependency failures.
