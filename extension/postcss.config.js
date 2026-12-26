import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';

/**
 * Convert Tailwind `rem` units to fixed `px` (1rem = 16px) so the Shadow DOM
 * floating card renders identically on YouTube (`html { font-size: 10px }`)
 * and Bilibili regardless of the host page's root font size.
 */
const remToPxPlugin = {
  postcssPlugin: 'videosider-rem-to-px',
  Declaration(decl) {
    if (decl.value && decl.value.includes('rem')) {
      decl.value = decl.value.replace(/(-?\d*\.?\d+)rem\b/g, (match, num) => {
        const px = Number.parseFloat(num) * 16;
        return Number.isFinite(px) ? `${Number(px.toFixed(3))}px` : match;
      });
    }
  },
};

export default {
  plugins: [tailwindcss(), autoprefixer(), remToPxPlugin],
};
