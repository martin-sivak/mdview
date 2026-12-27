import { defineConfig } from "vitest/config";

// On a build machine (Vercel sets VERCEL, most CI sets CI) test files run one
// at a time in child processes: in parallel they can starve a small runner and
// vitest aborts with an RPC timeout ("onTaskUpdate").
const ci = !!(process.env.VERCEL || process.env.CI);

// The Markdown pipeline (utils/md) is plain TypeScript with no Nuxt or Vue
// imports, so it is tested without the Nuxt test environment. Files that need
// a DOM declare `// @vitest-environment jsdom` at the top.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    pool: "forks",
    fileParallelism: !ci,
    testTimeout: ci ? 180000 : 30000,
    hookTimeout: ci ? 180000 : 30000,
  },
});
