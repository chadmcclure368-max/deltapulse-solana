import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/deltapulse-solana/",
  plugins: [react()],
  define: {
    global: "globalThis",
    "process.env": {},
  },
  resolve: {
    alias: {
      buffer: "buffer",
    },
    dedupe: ["@solana/web3.js", "@anchor-lang/core", "@solana/spl-token"],
  },
  optimizeDeps: {
    include: ["buffer", "bs58"],
    esbuildOptions: {
      define: {
        global: "globalThis",
      },
    },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 1800,
  },
});
