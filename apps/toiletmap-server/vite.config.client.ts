import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const outDir = path.resolve(import.meta.dirname, 'public/admin');
const client = path.resolve(import.meta.dirname, '../toiletmap-client');

/**
 * Copies the site's icon sprite and logo into public/admin/, so the admin uses the same files
 * as the site (served at /admin/sprites/solid.svg and /admin/logo.svg).
 */
const copySiteAssets = (): Plugin => ({
  name: 'admin-copy-site-assets',
  closeBundle() {
    const copies = [
      [path.join(client, 'public/sprites/solid.svg'), path.join(outDir, 'sprites/solid.svg')],
      [path.join(client, 'src/assets/logo.svg'), path.join(outDir, 'logo.svg')],
    ];
    for (const [from, to] of copies) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  },
});

export default defineConfig({
  publicDir: false, // Disable public dir to avoid conflicts with outDir
  plugins: [copySiteAssets()],
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: {
        'loos-list': path.resolve(import.meta.dirname, 'src/admin/pages/loos/client/index.client.tsx'),
        'search-autosubmit': path.resolve(import.meta.dirname, 'src/admin/scripts/search-autosubmit.ts'),
        // The design system's stylesheet plus src/admin/styles/admin.css, as styles.css.
        'styles': path.resolve(import.meta.dirname, 'src/admin/styles.ts')
      },
      output: {
        // Use fixed names for easier development, can add hashing later for production
        entryFileNames: '[name].js',
        chunkFileNames: '[name]-[hash].js',
        assetFileNames: '[name].[ext]'
      }
    },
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
  resolve: {
    alias: {
      '@client': path.resolve(import.meta.dirname, 'src/admin/pages/loos/client')
    }
  },
  // Optimize dependencies
  optimizeDeps: {
    include: ['hono/jsx', 'hono/jsx/dom']
  }
});
