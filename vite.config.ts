import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwind()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/[\\/]node_modules[\\/](?:@codemirror|@lezer|codemirror)[\\/]/.test(id)) return "codemirror";
        },
      },
    },
  },
  server: { host: "127.0.0.1", port: 1420, strictPort: true },
});
