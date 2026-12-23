import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';

// The mini program can reuse the public seasonal illustrations from this deployment.
const miniArtwork = {
  'christmas-header': 'christmas-decor/header.webp',
  'christmas-footer': 'christmas-decor/footer.webp',
  'crimson-top-hat': 'winter-snowmen/crimson-top-hat.webp',
  'crimson-knit': 'winter-snowmen/crimson-knit.webp',
  'dawn-bobble': 'winter-snowmen/dawn-bobble.webp',
  'dawn-earflaps': 'winter-snowmen/dawn-earflaps.webp',
};

function miniArtworkManifest(): Plugin {
  const references = new Map<string, string>();
  return {
    name: 'mini-artwork-manifest',
    apply: 'build',
    buildStart() {
      references.clear();
      for (const [key, file] of Object.entries(miniArtwork)) {
        const source = readFileSync(new URL(`./src/assets/${file}`, import.meta.url));
        references.set(key, this.emitFile({ type: 'asset', name: basename(file), source }));
      }
    },
    generateBundle() {
      const assets = Object.fromEntries([...references].map(([key, reference]) => [key, '/' + this.getFileName(reference)]));
      this.emitFile({ type: 'asset', fileName: 'mini-artwork.json', source: JSON.stringify({ version: 1, assets }) });
    },
  };
}

export default defineConfig({
  plugins: [vue(), miniArtworkManifest()],
  css: {
    postcss: {
      plugins: [{
        postcssPlugin: 'flag-ui-font-size',
        Once(root) {
          // Component styles also use fixed sizes. Only scale explicit text sizes;
          // inherited text and the shared typography variables already scale.
          root.walkDecls('font-size', declaration => {
            const size = declaration.value;
            if (/^(?:[\d.]+(?:px|rem)|clamp\(.+\))$/.test(size)) {
              declaration.value = `calc(${size} * var(--font-scale, 1))`;
            }
          });
        },
      }],
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_DEV_API_TARGET || 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
