import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";
import path from "path";

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [react()],
        resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
        test: {
          name: "app",
          environment: "jsdom",
          globals: true,
          setupFiles: ["./src/test/setup.ts"],
          include: ["src/**/*.{test,spec}.{ts,tsx}"],
        },
      },
      {
        // The server functions import supabase-js by URL, as Deno does.
        resolve: { alias: { "https://esm.sh/@supabase/supabase-js@2": "@supabase/supabase-js" } },
        test: {
          name: "supabase",
          environment: "node",
          include: ["supabase/tests/**/*.test.ts"],
        },
      },
    ],
  },
});
