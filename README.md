# MilevaTeX

**MilevaTeX** is a free, open-source collaborative LaTeX editor that runs entirely in your browser. No accounts. No installs. No servers reading your manuscripts. Just open a tab, share a link, and write.

> **Try it now:** [milevatex.com](https://milevatex.com/)

[![License: MIT](https://img.shields.io/badge/License-MIT-2AA198?style=flat-square)](./LICENSE)
[![100% Client-Side Compiler](https://img.shields.io/badge/pdflatex-WebAssembly-859900?style=flat-square)](https://milevatex.com/)
[![E2E Encrypted Rooms](https://img.shields.io/badge/Sync-AES--256--GCM_E2E-268BD2?style=flat-square)](https://milevatex.com/)

![MilevaTeX Collaborative Workspace — Live LaTeX Editor and Client-Side PDF Preview](./docs/images/workspace-editor.png)

---

## Why MilevaTeX?

Writing a thesis, math preprint, or problem set in LaTeX often means spending more time fighting tooling than actually writing:

- **Online editors lock collaboration behind paywalls**—capping co-authors, throttling compile times right before a deadline, and storing your unpublished research on remote databases.
- **Local setups break unpredictably**—a 5 GB TeX Live install that compiles cleanly on your machine fails with cryptic font or package errors on your co-author's laptop.

MilevaTeX was built to just work: open a browser, organize your drafts from a local-first **Dashboard**, invite co-authors with a single encrypted link, and compile real `pdflatex` PDFs directly on your own machine—even on a plane with zero Wi-Fi.

---

## What It Does

MilevaTeX gives you a complete LaTeX workspace inside a single browser tab, structured across three clean routes:

- **`/` — Landing & Live Sandbox:** Test-drive interactive LaTeX and SyncTeX right on the page before opening the app.
- **`/dashboard` — Your Personal Workspace Hub:** Manage all your projects, favorites, templates, useful packages, storage, and Guest settings locally.
- **`/workspace` — Split-Pane Collaborative Editor:** Write multi-file `.tex` and `.bib` documents, co-author in real time, and compile to PDF locally.

![MilevaTeX Dashboard — Jump Back, Library, Local Storage Meter, and Guest Session](./docs/images/dashboard-overview.png)

### Key Features

- **In-Browser `pdflatex` + BibTeX Compilation:** Runs a WebAssembly port of **BusyTeX** (`pdflatex` + `bibtex8` + TeX Live) inside a background Web Worker. Your `.tex` files are compiled locally—zero manuscript bytes are ever uploaded to a compile server.
- **Personal Dashboard & Local Library (`/dashboard`):**
  - **Jump Back:** Resume your most advanced manuscripts immediately, ranked by word count, multi-file depth, and saved snapshots.
  - **Library (`Proyectos`, `Recientes`, `Favoritos`):** Search, sort, rename, star favorites, and manage local projects transparently in **Guest Mode** (no sign-up wall) alongside a live **Local Storage** meter.
  - **Templates & Useful Packages Explorer:** Launch from **7 ready-to-compile templates** (*Academic Article*, *AMS Math Paper*, *Thesis / Report*, *Problem Set*, *Academic CV*, *Formal Letter*, *16:9 Slides*) or browse **12 pre-bundled LaTeX packages** (`mathtools`, `tikz`, `tcolorbox`, `booktabs`, `microtype`, `babel`, `natbib`, and more) with one-click `\usepackage` copy and runnable examples.
- **Real-Time Collaboration with End-to-End Encryption:** Share a `#room-xxxxxxxx!k=...` link to co-author simultaneously with live cursors, active-file presence dots, and line-linked margin comments. With **AES-256-GCM** enabled (on by default), your decryption key stays strictly inside the URL `#` fragment and never touches any server.
- **Built-In DOI Citation Lookup:** Paste a DOI or search by paper title/author right in the sidebar. MilevaTeX fetches clean BibTeX from Crossref and DataCite (zero API keys needed), deduplicates it into `refs.bib`, and inserts `\cite{key}` at your cursor.
- **SyncTeX & Readable Error Diagnostics:** Jump forward (`Ctrl+Shift+J`) from source lines to the exact PDF page and backward (`← Code`), while cryptic LaTeX `.log` output is translated into clickable error and warning cards.
- **Project-Aware Editor, Snapshots & `.zip` Portability:** Context-aware autocomplete for `\cite`, `\ref`, and figures; clipboard image paste (`Ctrl+V` saves straight into `figures/`); local snapshot history with line-by-line diffs; drag-and-drop Overleaf `.zip` import; and one-click `project.zip` export with your compiled PDF included.
- **True Offline Support:** After your first compile caches the WebAssembly TeX Live bundle via the Service Worker, reloading, editing, and compiling PDFs work **100% offline**—plus optional on-demand package resolution from any TeX Live CDN mirror.

![MilevaTeX Explorer — Curated Pre-Bundled LaTeX Packages with Copy & Live Demo](./docs/images/dashboard-explorer.png)

---

## How It Works Under the Hood

No complex backend architecture to decipher—everything boils down to four simple pieces:

![How MilevaTeX Works Under the Hood](./docs/images/how-it-works.svg)

1. **Your Browser Is the Compiler:** When you hit `Ctrl+Enter`, a dedicated Web Worker mounts your project files into an in-memory filesystem (`MEMFS`) and runs real `pdflatex` + `bibtex8` compiled to WebAssembly. It hands the resulting PDF bytes and SyncTeX index straight back to the preview pane.
2. **Local-First Vault (`IndexedDB` + Service Worker):** Every keystroke and version snapshot is saved locally in your browser's `IndexedDB`. Meanwhile, the Service Worker caches the App Shell and the WebAssembly TeX Live engine after the first download so subsequent sessions start fast and work offline.
3. **Ephemeral CRDT Sync (Zero Database):** Documents are modeled as conflict-free **Yjs** CRDTs. When two co-authors open the same room, a lightweight Cloudflare Durable Object (`CollabRoom`) relays tiny binary updates over WebSockets without ever writing a single `.tex` file to a database.
4. **URL-Fragment Encryption (`AES-256-GCM`):** Browsers never send the `#...` part of a URL over HTTP. MilevaTeX keeps your room key inside `#room-id!k=<secret>` and encrypts every sync frame in Web Crypto *before* it leaves your tab—so even the relay only sees opaque ciphertext.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **UI & Routing** | Vanilla ES2022 Modules + Solarized Flat CSS (`/`, `/dashboard`, `/workspace`) |
| **Editor** | CodeMirror 6 + project-aware LaTeX language intelligence |
| **Compiler** | `pdflatex` & `bibtex8` via WebAssembly (`BusyTeX` + TeX Live in Web Worker) |
| **Collaboration** | `Yjs` CRDTs + Web Crypto `AES-256-GCM` E2E encryption |
| **Local Storage** | `IndexedDB` (projects, snapshots, package cache) + Service Worker |
| **Edge Relay** | Cloudflare Workers + Durable Objects (`CollabRoom`, zero DB storage) |

---

## Running Locally

Clone the repository and start the dev server (Node.js 20+ recommended):

```bash
git clone https://github.com/0xfrijolito/milevatex.git
cd milevatex
npm install
npm run dev
```

Open `http://localhost:5173` in your browser:
- `/` — Landing page & interactive preview
- `/dashboard` — Project library, templates, packages, storage & settings
- `/workspace` — Collaborative LaTeX editor & PDF compiler

> **Compiler binaries (`public/wasm/`):** Place the 5 BusyTeX WebAssembly files inside `public/wasm/` for 100% offline local builds, or point `VITE_WASM_BASE_URL` in `.env.local` to a CORS-enabled R2/CDN bucket (see [`.env.example`](./.env.example) and [`DEPLOY.md`](./DEPLOY.md) for self-hosting instructions).

### Useful Scripts

```bash
npm run check          # Syntax-check all source, worker, and script modules
npm test               # Run the fast zero-dependency unit test suite
npm run test:fixtures  # Run end-to-end headless WASM pdflatex + BibTeX tests
npm run build          # Build production bundle into dist/
```

---

## Contributing

Found a bug, want to add a template, or have an idea to make writing LaTeX calmer? Fork the repository, make your changes, run `npm test`, and open a pull request.

## License

Distributed under the **[MIT License](./LICENSE)**.
