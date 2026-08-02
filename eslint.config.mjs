/**
 * Lint rules.
 *
 * Type-aware, because half of what is worth catching in TypeScript is
 * invisible without the types: a floating promise, an await on something that
 * was never a promise, a condition that is always true. That is not
 * hypothetical here. A pair of floating promises in the share codec turned a
 * handled error into an unhandled rejection, and it took a unit test to find
 * something the linter would have pointed at.
 *
 * Formatting is Prettier's job, not this file's; eslint-config-prettier turns
 * off every rule that would argue with it.
 */
import js from "@eslint/js";
import ts from "typescript-eslint";
import prettier from "eslint-config-prettier";

/**
 * Plain JavaScript run by node: build tooling and the unit tests. Outside the
 * typed program on purpose, so the type-aware rules have nothing to work with
 * and have to be switched off rather than left to fail.
 */
const NODE_FILES = ["tools/**/*.mjs", "tests/**/*.mjs", "vite.config.ts", "*.config.mjs"];

export default ts.config(
  {
    ignores: [
      "dist/**",
      ".test-build/**",
      "test-results/**",
      "playwright-report/**",
      ".wrangler/**",
    ],
  },
  js.configs.recommended,
  ...ts.configs.strictTypeChecked,
  ...ts.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // The tree is drawn by building strings and assigning innerHTML, which
      // is what makes a 40 000 row scroll smooth. Everything that goes in has
      // been through esc() or the highlighter; see src/rows.ts.
      "@typescript-eslint/no-non-null-assertion": "off",
      // `btn.onclick = () => send(...)` is how this codebase wires the
      // interface, and it is clear. The rule is guarding against accidentally
      // returning a void expression from something whose result matters, which
      // is not what any of these are.
      "@typescript-eslint/no-confusing-void-expression": "off",
      // `$<HTMLInputElement>("q")` is the point of that helper: the caller
      // knows what it asked for and the alternative is a cast at every call.
      "@typescript-eslint/no-unnecessary-type-parameters": "off",
      // `T[]` for simple types, `Array<T>` where the element type is a tuple
      // or a union and the brackets would pile up.
      "@typescript-eslint/array-type": ["error", { default: "array-simple" }],
      // An empty catch is a decision here, and every one of them has a comment
      // above it saying which decision.
      "@typescript-eslint/no-empty-function": ["error", { allow: ["arrowFunctions"] }],
      // Index loops are deliberate in the walks and the scanners: for-of
      // allocates an iterator per call, and these run once per node of a
      // document that can hold twenty six million of them.
      "@typescript-eslint/prefer-for-of": "off",
      // A promise nobody waits on is the bug class this config exists for.
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      // Template literals full of numbers are the normal case in here.
      "@typescript-eslint/restrict-template-expressions": [
        "error",
        { allowNumber: true, allowBoolean: true },
      ],
      "no-console": ["error", { allow: ["warn", "error"] }],
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },
  { ...ts.configs.disableTypeChecked, files: NODE_FILES },
  {
    files: NODE_FILES,
    languageOptions: {
      parserOptions: { projectService: false, project: false },
      globals: { process: "readonly", console: "readonly" },
    },
    rules: { "no-console": "off", "no-undef": "off" },
  },
  {
    // Playwright specs. An assertion about a thing that should always be there
    // is the point of the assertion, so the always-true check gets in the way,
    // and a response body is `any` by definition: checking its shape is what
    // the test is for.
    files: ["tests/e2e/**/*.ts"],
    rules: {
      "@typescript-eslint/no-unnecessary-condition": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/require-await": "off",
      "no-console": "off",
    },
  },
  prettier,
);
