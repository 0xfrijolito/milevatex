#!/usr/bin/env node
/**
 * Upload local WebAssembly & TeX Live assets from `public/wasm/` to a Cloudflare R2 bucket
 * with accurate MIME types and 24-hour revalidating cache headers (`stale-while-revalidate`).
 *
 * Usage:
 *   node scripts/upload-wasm-r2.mjs --bucket web-latex-wasm
 *   node scripts/upload-wasm-r2.mjs --bucket web-latex-wasm --dry-run
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const WASM_DIR = path.join(ROOT_DIR, 'public', 'wasm');

const CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=604800';

const WASM_FILES = [
  { file: 'busytex.js', contentType: 'application/javascript' },
  { file: 'busytex.wasm', contentType: 'application/wasm' },
  { file: 'texlive-basic.js', contentType: 'application/javascript' },
  { file: 'texlive-basic.data', contentType: 'application/octet-stream' },
  { file: 'texlive-extra.tar.gz', contentType: 'application/gzip' },
];

function printUsage() {
  console.log(`Usage: node scripts/upload-wasm-r2.mjs --bucket <bucket-name> [--dry-run]

Options:
  --bucket <name>   Cloudflare R2 bucket name (required)
  --dry-run         Print exact wrangler commands without executing them
  -h, --help        Show this help message`);
}

function parseArgs(argv) {
  let bucket = '';
  let dryRun = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--bucket') {
      bucket = argv[i + 1] || '';
      i += 1;
    } else if (arg.startsWith('--bucket=')) {
      bucket = arg.slice('--bucket='.length);
    } else {
      console.error(`Unknown argument: ${arg}`);
      printUsage();
      process.exit(1);
    }
  }

  return { bucket: bucket.trim(), dryRun, help };
}

function formatSize(bytes) {
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatCommandForDisplay(args) {
  const quote = (val) => (/[\s"]/g.test(val) ? `"${val.replace(/"/g, '\\"')}"` : val);
  return ['npx', ...args].map(quote).join(' ');
}

function main() {
  const { bucket, dryRun, help } = parseArgs(process.argv.slice(2));

  if (help) {
    printUsage();
    process.exit(0);
  }

  if (!bucket) {
    console.error('Error: --bucket <name> is required.\n');
    printUsage();
    process.exit(1);
  }

  const missingFiles = WASM_FILES.filter(({ file }) => !fs.existsSync(path.join(WASM_DIR, file)));
  if (missingFiles.length > 0) {
    console.error(
      `Error: Missing required WASM asset(s) in public/wasm/: ${missingFiles.map((f) => f.file).join(', ')}`
    );
    process.exit(1);
  }

  console.log(
    `${dryRun ? '[DRY RUN] ' : ''}Uploading ${WASM_FILES.length} WASM assets to R2 bucket "${bucket}"...\n`
  );

  for (const { file, contentType } of WASM_FILES) {
    const fullPath = path.join(WASM_DIR, file);
    const relPath = `public/wasm/${file}`;
    const sizeLabel = formatSize(fs.statSync(fullPath).size);
    const objectKey = `${bucket}/wasm/${file}`;

    const wranglerArgs = [
      'wrangler',
      'r2',
      'object',
      'put',
      objectKey,
      '--file',
      relPath,
      '--content-type',
      contentType,
      '--cache-control',
      CACHE_CONTROL,
      '--remote',
    ];

    const cmdDisplay = formatCommandForDisplay(wranglerArgs);
    console.log(`-> ${file} (${sizeLabel}, ${contentType})`);
    console.log(`   ${cmdDisplay}`);

    if (!dryRun) {
      const result = spawnSync('npx', wranglerArgs, {
        cwd: ROOT_DIR,
        stdio: 'inherit',
      });
      if (result.error) {
        console.error(`Failed to invoke npx wrangler: ${result.error.message}`);
        process.exit(1);
      }
      if (result.status !== 0) {
        console.error(`Upload failed for ${file} (exit code ${result.status ?? 1}).`);
        process.exit(result.status ?? 1);
      }
    }
  }

  console.log(
    dryRun
      ? '\n[DRY RUN] Completed. Re-run without --dry-run after authenticating with `npx wrangler login`.'
      : '\nAll 5 WASM assets uploaded to Cloudflare R2 successfully.'
  );
}

main();
