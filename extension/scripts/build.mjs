import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');

async function run() {
  if (existsSync(distDir)) {
    rmSync(distDir, { recursive: true, force: true });
  }
  mkdirSync(distDir, { recursive: true });

  console.log('[VideoSider] Building Side Panel UI...');
  await build({
    root: rootDir,
    base: './',
    plugins: [react()],
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      rollupOptions: {
        input: {
          sidepanel: resolve(rootDir, 'sidepanel.html'),
        },
      },
    },
  });

  console.log('[VideoSider] Building MV3 Background Service Worker...');
  await build({
    root: rootDir,
    configFile: false,
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      lib: {
        entry: resolve(rootDir, 'src/background/index.ts'),
        formats: ['es'],
        fileName: () => 'background.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  console.log('[VideoSider] Building Content Script...');
  await build({
    root: rootDir,
    configFile: false,
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      lib: {
        entry: resolve(rootDir, 'src/content/index.ts'),
        formats: ['iife'],
        name: 'VideoSiderContent',
        fileName: () => 'content.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  console.log('[VideoSider] Copying manifest and icons...');
  copyFileSync(resolve(rootDir, 'manifest.json'), resolve(distDir, 'manifest.json'));
  const iconsSrc = resolve(rootDir, 'public/icons');
  const iconsDst = resolve(distDir, 'icons');
  if (existsSync(iconsSrc)) {
    cpSync(iconsSrc, iconsDst, { recursive: true });
  }

  console.log('[VideoSider] Extension build complete -> extension/dist/');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
