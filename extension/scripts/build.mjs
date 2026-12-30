import { build } from 'vite';
import react from '@vitejs/plugin-react';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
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

  const OPTIONAL_WALLPAPERS = [
    { presetId: 'green-cartoon', filename: 'eyecare-green.jpg' },
    { presetId: 'cream-cartoon', filename: 'eyecare-cream.jpg' },
  ];
  const wallpapersSrc = resolve(rootDir, 'public/wallpapers');
  const detectedWallpapers = OPTIONAL_WALLPAPERS.filter(({ filename }) =>
    existsSync(resolve(wallpapersSrc, filename))
  );
  const availableWallpaperPresets = detectedWallpapers.map((w) => w.presetId);
  const sharedDefine = {
    'process.env.NODE_ENV': JSON.stringify('production'),
    __AVAILABLE_WALLPAPER_PRESETS__: JSON.stringify(availableWallpaperPresets),
  };

  console.log(
    `[VideoSider] Optional wallpapers detected: ${
      availableWallpaperPresets.length > 0
        ? detectedWallpapers.map((w) => w.filename).join(', ')
        : 'none (solid eye-care fallback mode)'
    }`
  );

  console.log('[VideoSider] Building MV3 Background Service Worker...');
  await build({
    root: rootDir,
    configFile: false,
    define: sharedDefine,
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      copyPublicDir: false,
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
    define: sharedDefine,
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      copyPublicDir: false,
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
    define: sharedDefine,
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      copyPublicDir: false,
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

  console.log('[VideoSider] Copying manifest, icons, and available optional assets...');
  const manifest = JSON.parse(readFileSync(resolve(rootDir, 'manifest.json'), 'utf8'));
  if (Array.isArray(manifest.web_accessible_resources)) {
    const wallpaperResources = detectedWallpapers.map((w) => `wallpapers/${w.filename}`);
    manifest.web_accessible_resources = manifest.web_accessible_resources
      .map((entry) => {
        if (!Array.isArray(entry.resources) || !entry.resources.includes('wallpapers/*')) {
          return entry;
        }
        return {
          ...entry,
          resources: entry.resources.flatMap((res) =>
            res === 'wallpapers/*' ? wallpaperResources : [res]
          ),
        };
      })
      .filter((entry) => Array.isArray(entry.resources) && entry.resources.length > 0);
  }
  writeFileSync(
    resolve(distDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8'
  );

  const iconsSrc = resolve(rootDir, 'public/icons');
  const iconsDst = resolve(distDir, 'icons');
  if (existsSync(iconsSrc)) {
    cpSync(iconsSrc, iconsDst, { recursive: true });
  }
  const wallpapersDst = resolve(distDir, 'wallpapers');
  if (detectedWallpapers.length > 0) {
    mkdirSync(wallpapersDst, { recursive: true });
    for (const { filename } of detectedWallpapers) {
      copyFileSync(resolve(wallpapersSrc, filename), resolve(wallpapersDst, filename));
    }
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
