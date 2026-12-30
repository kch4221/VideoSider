import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import {
  buildWallpaperDefines,
  resolveBundledWallpapers,
} from './scripts/wallpaperResolver.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const wallpapersDir = resolve(__dirname, 'public/wallpapers');
const { define: wallpaperDefine } = buildWallpaperDefines(
  resolveBundledWallpapers(wallpapersDir)
);

export default defineConfig({
  plugins: [react()],
  base: './',
  define: {
    ...wallpaperDefine,
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
  },
});
