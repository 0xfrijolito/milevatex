# Guía de Despliegue: Cloudflare Pages + Cloudflare R2 ($0/mes)

Esta guía te permite publicar **Web LaTeX** hoy mismo por **$0** sin necesidad de comprar un dominio propio, sirviendo la aplicación estática desde **Cloudflare Pages** (`*.pages.dev`) y los binarios WebAssembly + TeX Live (~135 MB) desde **Cloudflare R2** (`pub-*.r2.dev`) con caché persistente en el navegador vía Service Worker.

---

## Arquitectura de Producción

- **Cloudflare Workers + Durable Objects (`wrangler.jsonc`, `worker/index.js`)**: sirve el frontend estático desde `./dist` (`env.ASSETS`, < 1 MB), el Service Worker (`/sw.js`), el endpoint de salud (`/api/collab-health`) y la sincronización colaborativa en tiempo real entre dispositivos en `wss://<host>/ws/<roomId>` mediante el Durable Object `CollabRoom` (WebSocket Hibernation API en el plan gratuito con SQLite, sin escritura en base de datos).
- **Cloudflare R2** (`https://pub-xxxx.r2.dev/wasm/`): aloja los 5 binarios pesados (`busytex.wasm`, `texlive-basic.data`, `busytex.js`, `texlive-basic.js`, `texlive-extra.tar.gz`), que exceden el límite de 25 MiB por archivo y están ignorados en Git.
- **Service Worker (`public/sw.js`)**: cachea localmente las descargas de `/wasm/*` (incluyendo orígenes externos como R2) en `CacheStorage` (`web-latex-wasm-v1`), de modo que cada usuario descarga los binarios una sola vez.
- **Colaboración automática (`/ws/<roomId>`)**: en producción (`*.workers.dev` o dominio propio) el cliente se conecta automáticamente a `wss://<host>/ws/<roomId>` sin configurar variables extra. En desarrollo local (`localhost`), el WebSocket permanece inactivo por defecto para usar `BroadcastChannel` sin errores en consola (puedes activarlo con `VITE_WS_BASE_URL=ws://localhost:8787` o `?ws=1` / `?ws=ws://...`).

---

## Paso 1: Crear el bucket en Cloudflare R2 y habilitar CORS

1. Entra al panel de [Cloudflare Dashboard](https://dash.cloudflare.com/) y abre **R2 Object Storage**.
2. Crea un bucket nuevo, por ejemplo: `web-latex-wasm`.
3. Abre la pestaña **Settings** del bucket:
   - En **Public Development URL** (`R2.dev subdomain`), haz clic en **Allow Access** y copia la URL generada (tendrá la forma `https://pub-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.r2.dev`).
   - En **CORS Policy**, pega el contenido de [`r2-cors.json`](./r2-cors.json) y guarda los cambios:
     ```json
     [
       {
         "AllowedOrigins": ["*"],
         "AllowedMethods": ["GET", "HEAD"],
         "AllowedHeaders": ["*"],
         "ExposeHeaders": ["Content-Length", "Content-Type", "ETag"],
         "MaxAgeSeconds": 86400
       }
     ]
     ```

---

## Paso 2: Subir `public/wasm/*` a Cloudflare R2

Autentícate con Wrangler (solo una vez en tu equipo):

```bash
npx wrangler login
```

Puedes previsualizar los comandos exactos de subida antes de ejecutarlos:

```bash
node scripts/upload-wasm-r2.mjs --bucket web-latex-wasm --dry-run
```

Luego sube los 5 archivos con sus tipos MIME y cabeceras `immutable`:

```bash
node scripts/upload-wasm-r2.mjs --bucket web-latex-wasm
```

Comprueba que un archivo responde correctamente con CORS (debe devolver `200 OK` y `access-control-allow-origin: *`):

```bash
curl -I -H "Origin: https://example.com" https://pub-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.r2.dev/wasm/busytex.js
```

---

## Paso 3: Subir el repositorio ligero a GitHub

El archivo `.gitignore` excluye automáticamente los binarios pesados en `public/wasm/` (`*.wasm`, `*.data`, `*.js`, `*.tar.gz`), conservando únicamente `public/wasm/.gitkeep` y tus archivos locales intactos en disco.

Verifica antes de hacer commit que no haya binarios grandes rastreados por Git:

```bash
git ls-files public/wasm
# Debe mostrar solo: public/wasm/.gitkeep
```

Sube el código a tu repositorio de GitHub:

```bash
git add .
git commit -m "Configure Cloudflare Pages + R2 deployment"
git push -u origin main
```

---

## Paso 4: Configurar Cloudflare Pages

1. En el panel de Cloudflare, ve a **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
2. Selecciona tu repositorio de GitHub (`web_latex`).
3. Configura los parámetros de compilación:
   - **Framework preset**: `None` (o `Vite`)
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
4. En **Environment variables (Production y Preview)** agrega:
   - `VITE_WASM_BASE_URL` = `https://pub-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.r2.dev/wasm/`
   - *(Opcional)* `VITE_SIGNALING_URL` = `wss://tu-signaling-server.example.com` (si lo dejas vacío, la sincronización entre pestañas del mismo navegador funciona sin servidores externos y siempre puedes sobreescribirlo con `?signaling=wss://...`).
5. Haz clic en **Save and Deploy**.

> Cuando `VITE_WASM_BASE_URL` apunta a una URL `http://` o `https://`, `vite.config.js` omite `dist/wasm/` automáticamente para que `dist/` pese **< 1 MB**. En desarrollo local (`npm run build` sin esa variable), `dist/wasm/` se mantiene intacto para que `npm run preview` siga funcionando sin internet.

---

## Paso 5: Migrar después a un dominio propio (sin cambiar código)

Cuando adquieras un dominio (por ejemplo `tudominio.com`) y lo añadas a Cloudflare DNS:

1. **Frontend en Pages**:
   - Ve a tu proyecto de Cloudflare Pages → **Custom domains** → **Set up a custom domain**.
   - Agrega `tudominio.com` (y opcionalmente `www.tudominio.com`).
2. **Binarios WASM en R2**:
   - Ve a tu bucket `web-latex-wasm` en R2 → **Settings** → **Custom Domains** → **Connect Domain**.
   - Conecta `wasm.tudominio.com` (Cloudflare creará el registro DNS y el certificado SSL automáticamente).
   - *(Opcional)* Puedes desactivar la URL pública `pub-*.r2.dev` y restringir `AllowedOrigins` en la política CORS de R2 a `["https://tudominio.com"]`.
3. **Actualizar variable de entorno**:
   - En Cloudflare Pages → **Settings** → **Environment variables**, cambia:
     ```text
     VITE_WASM_BASE_URL=https://wasm.tudominio.com/wasm/
     ```
   - Dispara un nuevo despliegue (**Retry deployment**) desde el panel de Pages.

No se requiere ningún cambio en el código fuente.
