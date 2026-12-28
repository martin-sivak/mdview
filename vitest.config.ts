import { defineConfig } from "vitest/config";

// On a build machine (Vercel sets VERCEL, most CI sets CI) test files run one
// at a time in child processes: in parallel they can starve a small runner and
// vitest aborts with an RPC timeout ("onTaskUpdate").
// (read through globalThis: the project has no Node type definitions)
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const ci = !!(env.VERCEL || env.CI);

// The Markdown pipeline (utils/md) is plain TypeScript with no Nuxt or Vue
// imports, so it is tested without the Nuxt test environment. Files that need
// a DOM declare `// @vitest-environment jsdom` at the top.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    pool: "forks",
    // Node 25+ defines its own global localStorage (undefined without
    // --localstorage-file), which hides jsdom's in the test workers.
    poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } },
    fileParallelism: !ci,
    testTimeout: ci ? 180000 : 30000,
    hookTimeout: ci ? 180000 : 30000,
  },
});
