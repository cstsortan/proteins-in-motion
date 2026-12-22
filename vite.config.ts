import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// OpenMM runs on real threads (SharedArrayBuffer), which browsers only allow on
// cross-origin isolated pages. Every remote source we call sends CORS headers.
const isolation = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
    plugins: [react()],
    server: { headers: isolation, port: 5173 },
    preview: { headers: isolation, port: 5173 },
    worker: { format: 'es' },
    build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
    test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
