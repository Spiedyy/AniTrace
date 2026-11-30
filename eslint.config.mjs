// Flat config as described in node_modules/next/dist/docs/01-app/03-api-reference/05-config/03-eslint.md
// (Next 16 removed `next lint`; run `pnpm lint`).
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Node scripts and test files run outside the app bundle.
    files: ["scripts/**/*.mjs", "tests/**/*.ts"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated / local output
    "data/**",
    "eval/results/**",
    "test-results/**",
    "playwright-report/**",
    ".vitest/**",
  ]),
]);

export default eslintConfig;
