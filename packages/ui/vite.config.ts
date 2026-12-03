import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' lets Electron load the built files straight from disk.
export default defineConfig({ base: './', plugins: [react()] });
