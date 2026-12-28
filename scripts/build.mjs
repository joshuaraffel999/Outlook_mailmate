import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { ensureIcons } from './generate-icons.mjs';

const root = process.cwd();

function parseTargets() {
  const arg = process.argv.find((a) => a.startsWith('--target='));
  const val = arg ? arg.slice('--target='.length).toLowerCase() : 'firefox';
  if (val === 'all') return ['firefox', 'chrome'];
  if (val === 'chrome') return ['chrome'];
  return ['firefox'];
}

async function buildTarget(target) {
  const isChrome = target === 'chrome';
  const outDir = resolve(root, isChrome ? 'dist-chrome' : 'dist');
  const manifestSrc = isChrome
    ? resolve(root, 'manifests/manifest.chrome.json')
    : resolve(root, 'public/manifest.json');

  ensureIcons(resolve(root, 'public/icons'));

  const defineVars = {
    __MAILMATE_TARGET__: JSON.stringify(target),
  };

  // 1. Build UI pages (dashboard.html, popup.html)
  await build({
    configFile: false,
    root,
    base: './',
    plugins: [react()],
    publicDir: resolve(root, 'public'),
    define: defineVars,
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      rollupOptions: {
        input: {
          dashboard: resolve(root, 'dashboard.html'),
          popup: resolve(root, 'popup.html'),
        },
      },
    },
  });

  // Ensure the exact target manifest.json is written into outDir
  copyFileSync(manifestSrc, resolve(outDir, 'manifest.json'));

  // 2. Build self-contained IIFE background.js (works as Firefox event script & Chrome MV3 service worker)
  await build({
    configFile: false,
    root,
    publicDir: false,
    define: defineVars,
    build: {
      outDir,
      emptyOutDir: false,
      sourcemap: false,
      lib: {
        entry: resolve(root, 'src/background/index.ts'),
        name: 'MailMateBackground',
        formats: ['iife'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          extend: true,
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 3. Build self-contained IIFE content.js
  await build({
    configFile: false,
    root,
    publicDir: false,
    define: defineVars,
    build: {
      outDir,
      emptyOutDir: false,
      sourcemap: false,
      lib: {
        entry: resolve(root, 'src/content/index.ts'),
        name: 'MailMateContent',
        formats: ['iife'],
        fileName: () => 'content.js',
      },
      rollupOptions: {
        output: {
          extend: true,
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 4. Copy pdfjs-dist worker locally for MV3 CSP compliance
  const workerCandidates = [
    resolve(root, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs'),
    resolve(root, 'node_modules/pdfjs-dist/build/pdf.worker.mjs'),
  ];
  const workerSrc = workerCandidates.find((p) => existsSync(p));
  if (workerSrc) {
    mkdirSync(outDir, { recursive: true });
    copyFileSync(workerSrc, resolve(outDir, 'pdf.worker.min.mjs'));
  }

  // Remove any stray unused files if needed
  const unusedManifest = resolve(outDir, 'manifest.chrome.json');
  if (existsSync(unusedManifest)) rmSync(unusedManifest);

  console.log(`\nMailMate (${target}) built successfully -> ${isChrome ? 'dist-chrome/' : 'dist/'}`);
}

async function main() {
  const targets = parseTargets();
  for (const t of targets) {
    await buildTarget(t);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
