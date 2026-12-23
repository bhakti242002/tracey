import { defineConfig } from 'vite'

// Builds the parser and analyzer as a Node library for bin/tracey.mjs.
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist-cli',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    lib: {
      entry: 'src/cli/core.ts',
      formats: ['es'],
      fileName: () => 'core.js',
    },
  },
})
