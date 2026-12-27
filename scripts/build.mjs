import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { ensureIcons } from './generate-icons.mjs';

const root = process.cwd();
const distDir = resolve(root, 'dist');

async function main() {
  ensureIcons(resolve(root, 'public/icons'));

  // 1. Build UI pages (dashboard.html, popup.html) + copy public/ (manifest.json + icons)
  await build({
    configFile: false,
    root,
    base: './',
    plugins: [react()],
    publicDir: resolve(root, 'public'),
    build: {
      outDir: distDir,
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

  // 2. Build self-contained IIFE background.js
  await build({
    configFile: false,
    root,
    publicDir: false,
    build: {
      outDir: distDir,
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
    build: {
      outDir: distDir,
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

  // 4. Copy pdfjs-dist worker locally for Firefox MV3 CSP compliance
  const workerCandidates = [
    resolve(root, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs'),
    resolve(root, 'node_modules/pdfjs-dist/build/pdf.worker.mjs'),
  ];
  const workerSrc = workerCandidates.find((p) => existsSync(p));
  if (workerSrc) {
    mkdirSync(distDir, { recursive: true });
    copyFileSync(workerSrc, resolve(distDir, 'pdf.worker.min.mjs'));
  }

  console.log('\nMailMate for Outlook built successfully -> dist/');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
