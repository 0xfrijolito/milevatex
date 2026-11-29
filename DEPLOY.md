# Guía de Despliegue: Cloudflare Workers + Durable Objects + Cloudflare R2 ($0/mes)

Esta guía te permite publicar **Web LaTeX** por **$0** sin necesidad de dominio propio, sirviendo el frontend estático (`dist/`, < 1 MB) y el relay colaborativo en tiempo real (`CollabRoom` Durable Object) desde **Cloudflare Workers** (`*.workers.dev`), y los binarios WebAssembly + TeX Live (~133 MB) desde **Cloudflare R2** (`pub-*.r2.dev`) con caché persistente en el navegador vía Service Worker.

---

## Arquitectura de Producción

- **Cloudflare Workers + Durable Objects (`wrangler.jsonc`, `worker/index.js`)**: sirve el frontend estático desde `./dist` (`env.ASSETS`, < 1 MB) añadiendo cabeceras de seguridad (`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`), el Service Worker (`/sw.js`), el endpoint de salud (`/api/collab-health`) y la sincronización colaborativa en tiempo real entre dispositivos en `wss://<host>/ws/<roomId>` mediante el Durable Object `CollabRoom` (WebSocket Hibernation API en el plan gratuito con SQLite, sin escritura en base de datos, protección contra suplantación de `clientId`, límite de 120 mensajes/s y 4 MiB/s por socket).
- **Cloudflare R2** (`https://pub-xxxx.r2.dev/wasm/`): aloja los 5 binarios pesados (`busytex.wasm`, `texlive-basic.data`, `busytex.js`, `texlive-basic.js`, `texlive-extra.tar.gz`), que exceden el límite de 25 MiB por archivo y están ignorados en Git, servidos con `Cache-Control: public, max-age=86400, stale-while-revalidate=604800` para permitir actualizaciones sin atrapar navegadores en cachés inmutables de 1 año.
- **Service Worker (`public/sw.js`)**: cachea localmente tanto el App Shell (`web-latex-shell-v1`, navegación network-first y assets estáticos stale-while-revalidate) como las descargas de `/wasm/*` (`web-latex-wasm-v2`, cache-first incluyendo orígenes externos como R2), permitiendo recargas 100% offline tras la primera carga.
- **Colaboración automática (`/ws/<roomId>`)**: en producción (`*.workers.dev` o dominio propio) el cliente se conecta automáticamente a `wss://<host>/ws/<roomId>` sin configurar variables extra. En desarrollo local (`localhost`), el WebSocket permanece inactivo por defecto para usar `BroadcastChannel` sin errores en consola (puedes activarlo con `VITE_WS_BASE_URL=ws://localhost:8787` o `?ws=1` / `?ws=ws://...`).
- **Persistencia local offline (`src/persistence.js`)**: las salas se guardan automáticamente en IndexedDB (`web-latex-rooms`) en el navegador de cada usuario sin escribir datos en servidores.

---

## Paso 1: Crear el bucket en Cloudflare R2 y habilitar CORS

1. Entra al panel de [Cloudflare Dashboard](https://dash.cloudflare.com/) y abre **R2 Object Storage**.
2. Crea un bucket nuevo, por ejemplo: `web-latex-wasm`.
3. Abre la pestaña **Settings** del bucket:
   - En **Public Development URL** (`R2.dev subdomain`), haz clic en **Allow Access** y copia la URL generada (`https://pub-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.r2.dev`).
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

Previsualiza los comandos exactos antes de subir:

```bash
npm run upload:wasm -- --bucket web-latex-wasm --dry-run
```

Sube los 5 archivos con sus tipos MIME y la cabecera `Cache-Control: public, max-age=86400, stale-while-revalidate=604800` (el Service Worker sigue cacheándolos localmente en el navegador, mientras R2 permite actualizar binarios sin esperar un año):

```bash
npm run upload:wasm -- --bucket web-latex-wasm
```

Comprueba que un archivo responde con CORS (`200 OK`, `access-control-allow-origin: *` y `cache-control: public, max-age=86400, stale-while-revalidate=604800`):

```bash
curl -I -H "Origin: https://example.com" https://pub-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.r2.dev/wasm/busytex.js
```

---

## Paso 3: Verificar el repositorio y compilar el frontend

El archivo `.gitignore` excluye automáticamente los binarios pesados en `public/wasm/` (`*.wasm`, `*.data`, `*.js`, `*.tar.gz`), conservando únicamente `public/wasm/.gitkeep`.

Verifica que no haya binarios grandes rastreados:

```bash
git ls-files public/wasm
# Debe mostrar solo: public/wasm/.gitkeep
```

Compila el bundle de producción apuntando a tu URL pública de R2 (cuando `VITE_WASM_BASE_URL` es `http(s)://`, `vite.config.js` omite `dist/wasm/` automáticamente para que `dist/` pese **< 1 MB**):

```bash
VITE_WASM_BASE_URL=https://pub-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.r2.dev/wasm/ npm run build
```

> En desarrollo local (`npm run build` sin `VITE_WASM_BASE_URL`), `dist/wasm/` se mantiene intacto para que `npm run preview` funcione sin internet.

---

## Paso 4: Desplegar en Cloudflare Workers + Durable Objects

Despliega el Worker (`worker/index.js`), los archivos estáticos (`./dist`) y el Durable Object `CollabRoom` definidos en `wrangler.jsonc`:

```bash
npx wrangler deploy
```

> **Nota:** No uses Cloudflare Pages para el despliegue principal si necesitas colaboración entre dispositivos, ya que el Durable Object `CollabRoom` (`/ws/<roomId>`) requiere **Cloudflare Workers**.

Verifica que el endpoint de salud del relay colaborativo responda y que las cabeceras de seguridad (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security`) estén activas:

```bash
curl https://<tu-worker>.workers.dev/api/collab-health
# {"ok":true,"transport":"cloudflare-durable-object-ws"}
curl -I https://<tu-worker>.workers.dev/
```

### Restringir orígenes WebSocket (opcional, recomendado en producción)

Puedes configurar la variable de entorno `ALLOWED_ORIGINS` (separada por comas) en tu Worker para aceptar conexiones `/ws/<roomId>` únicamente desde tus dominios:

```bash
npx wrangler secret put ALLOWED_ORIGINS
# Ejemplo: https://web-latex.tudominio.com,https://tudominio.com
```

---

## Paso 5: Migrar a un dominio propio (sin cambiar código)

Cuando añadas un dominio propio (por ejemplo `tudominio.com`) a Cloudflare DNS:

1. **Worker + Durable Object en dominio propio**:
   - En Cloudflare Dashboard → **Workers & Pages** → tu Worker `web-latex` → **Settings** → **Domains & Routes** → **Add** → **Custom domain**.
   - Agrega `tudominio.com` (o `latex.tudominio.com`).
2. **Binarios WASM en R2**:
   - En R2 → tu bucket `web-latex-wasm` → **Settings** → **Custom Domains** → **Connect Domain**.
   - Conecta `wasm.tudominio.com`.
   - *(Opcional)* Desactiva `pub-*.r2.dev` y restringe `AllowedOrigins` en CORS de R2 a `["https://tudominio.com"]`.
3. **Recompilar y redesplegar**:
   ```bash
   VITE_WASM_BASE_URL=https://wasm.tudominio.com/wasm/ npm run build
   npx wrangler deploy
   ```
   Si usas `ALLOWED_ORIGINS`, actualízalo para incluir `https://tudominio.com`.
