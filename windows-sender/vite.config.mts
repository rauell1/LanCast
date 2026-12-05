import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  server: { host: "0.0.0.0", port: 5173, strictPort: true, allowedHosts: true },
  test: { environment: "node", exclude: ["**/node_modules/**", "**/dist/**", "**/dist-electron/**", "**/release/**"] },
});
