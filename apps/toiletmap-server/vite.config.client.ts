import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const outDir = path.resolve(import.meta.dirname, 'public/admin');
const client = path.resolve(import.meta.dirname, '../toiletmap-client');
/** Open Sans's licence, from @fontsource/open-sans (a dependency of the design system). */
const openSansLicence = createRequire(
  createRequire(import.meta.url).resolve('toiletmap-design-system/fonts.css'),
).resolve('@fontsource/open-sans/LICENSE');
const isFont = (name: string | undefined) => /\.woff2?$/.test(name ?? '');

/**
 * Copies the site's icon sprite and logo into public/admin/, so the admin uses the same files
 * as the site (served at /admin/sprites/solid.svg and /admin/logo.svg), and Open Sans's
 * licence next to its font files (/admin/fonts/open-sans-LICENSE.txt): the SIL Open Font
 * License requires it to go with every copy of the font.
 */
const copySiteAssets = (): Plugin => ({
  name: 'admin-copy-site-assets',
  closeBundle() {
    const copies = [
      [path.join(client, 'public/sprites/solid.svg'), path.join(outDir, 'sprites/solid.svg')],
      [path.join(client, 'src/assets/logo.svg'), path.join(outDir, 'logo.svg')],
      [openSansLicence, path.join(outDir, 'fonts/open-sans-LICENSE.txt')],
    ];
    for (const [from, to] of copies) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  },
});

export default defineConfig({
  // The output is served from /admin/, so URLs the build writes (the font files in
  // styles.css) start there.
  base: '/admin/',
  publicDir: false, // Disable public dir to avoid conflicts with outDir
  plugins: [copySiteAssets()],
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: {
        'loos-list': path.resolve(import.meta.dirname, 'src/admin/pages/loos/client/index.client.tsx'),
        // The design system's stylesheet plus src/admin/styles/admin.css, as styles.css.
        'styles': path.resolve(import.meta.dirname, 'src/admin/styles.ts')
      },
      output: {
        // Fixed entry names: the admin pages link /admin/loos-list.js and /admin/styles.css.
        entryFileNames: '[name].js',
        chunkFileNames: '[name]-[hash].js',
        // Open Sans's files (from toiletmap-design-system/fonts.css) go in /admin/fonts/.
        assetFileNames: (asset) => (isFont(asset.names[0]) ? 'fonts/[name].[ext]' : '[name].[ext]')
      }
    },
    // Font files stay files: the admin's policy has no data: in font-src, and Vite would
    // inline the smallest (under 4 KiB) as data: URLs.
    assetsInlineLimit: (file) => (isFont(file) ? false : undefined),
    // Generate source maps for debugging
    sourcemap: true,
    // Optimize for modern browsers
    target: 'es2020',
    minify: 'esbuild'
  },
  esbuild: {
    // CLIENT-SIDE JSX - this is critical!
    jsxImportSource: 'hono/jsx/dom'
  },
  // Optimize dependencies
  optimizeDeps: {
    include: ['hono/jsx', 'hono/jsx/dom']
  }
});
