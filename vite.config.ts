import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vite';
import { catalog } from './tools/catalog.ts';

const root = resolve(import.meta.dirname, 'songs');

export default defineConfig({
  base: './',
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three-core', test: /three\.core\.js$/ },
            { name: 'three-webgl', test: /three\.module\.js$/ },
          ],
        },
      },
    },
  },
  plugins: [{
    name: 'acoustic-hero-songs',
    configureServer(server) {
      // Файлы треков отдаёт сам Vite. При добавлении песни перезапуск не нужен.
      server.middlewares.use('/songs/index.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ songs: catalog(root) }));
      });
    },
    writeBundle({ dir }) {
      const dest = join(dir!, 'songs');
      const songs = catalog(root, true);
      for (const { slug, files } of songs) {
        mkdirSync(join(dest, slug), { recursive: true });
        for (const file of files) copyFileSync(join(root, slug, file), join(dest, slug, file));
      }
      writeFileSync(join(dest, 'index.json'), JSON.stringify({ songs }, null, 2) + '\n');
    },
  }],
});
