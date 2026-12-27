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

  console.log('[VideoSider] Building MV3 Background Service Worker...');
  await build({
    root: rootDir,
    configFile: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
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

  console.log('[VideoSider] Building Shadow DOM Floating Card Content Script...');
  await build({
    root: rootDir,
    configFile: false,
    plugins: [react()],
    css: {
      postcss: rootDir,
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      cssCodeSplit: false,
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

  console.log('[VideoSider] Building Bilibili document_start Eye-Care Theme Script...');
  await build({
    root: rootDir,
    configFile: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      lib: {
        entry: resolve(rootDir, 'src/content/bilibiliTheme.ts'),
        formats: ['iife'],
        name: 'VideoSiderBilibiliTheme',
        fileName: () => 'bilibili-theme.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  console.log('[VideoSider] Copying manifest, icons, and wallpapers...');
  copyFileSync(resolve(rootDir, 'manifest.json'), resolve(distDir, 'manifest.json'));
  const iconsSrc = resolve(rootDir, 'public/icons');
  const iconsDst = resolve(distDir, 'icons');
  if (existsSync(iconsSrc)) {
    cpSync(iconsSrc, iconsDst, { recursive: true });
  }
  const wallpapersSrc = resolve(rootDir, 'public/wallpapers');
  const wallpapersDst = resolve(distDir, 'wallpapers');
  if (existsSync(wallpapersSrc)) {
    cpSync(wallpapersSrc, wallpapersDst, { recursive: true });
  }
  const live2dSrc = resolve(rootDir, 'public/live2d');
  const live2dDst = resolve(distDir, 'live2d');
  if (existsSync(live2dSrc)) {
    cpSync(live2dSrc, live2dDst, { recursive: true });
  }

  console.log('[VideoSider] Extension build complete -> extension/dist/');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
