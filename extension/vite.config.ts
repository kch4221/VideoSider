import { existsSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const __dirname = dirname(fileURLToPath(import.meta.url));
const wallpapersDir = resolve(__dirname, 'public/wallpapers');
const availableWallpaperPresets = [
  { presetId: 'green-cartoon', filename: 'eyecare-green.jpg' },
  { presetId: 'cream-cartoon', filename: 'eyecare-cream.jpg' },
]
  .filter(({ filename }) => existsSync(resolve(wallpapersDir, filename)))
  .map(({ presetId }) => presetId);

export default defineConfig({
  plugins: [react()],
  base: './',
  define: {
    __AVAILABLE_WALLPAPER_PRESETS__: JSON.stringify(availableWallpaperPresets),
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
  },
});
