import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/**
 * Map the single package's outlets to their source when the tests import them
 * by name, so tests run against source without a prior build. More specific
 * outlets must be listed before the bare package name (Vite prefix-matches).
 */
export default defineConfig({
  resolve: {
    alias: [
      // `dsh >= 0.3.0` makes ui-slots an `immediately` dynamic Client package:
      // its Node package root is an empty Host entry, and its values live in
      // `<package>/client`. Map the exact root specifier to that client source
      // (the built `lib/client.js` registers a browser module table instead of
      // exporting values), so Node-based client tests still get the real core.
      {
        find: /^@deepseek-ai\/dsh-client-ui-slots$/,
        replacement: fileURLToPath(new URL('node_modules/@deepseek-ai/dsh-client-ui-slots/src/client/index.ts', import.meta.url)),
      },
      // The testkit's built barrel pulls in an old `@deepseek-ai/dsh-agent`
      // peer that still imports the removed `@deepseek-ai/dsh-llm/brand`
      // outlet; the needed brand value now lives at the package root.
      {
        find: /^@deepseek-ai\/dsh-llm\/brand$/,
        replacement: '@deepseek-ai/dsh-llm',
      },
      {
        find: '@studyzy/dsh-suggest-prompt/client',
        replacement: fileURLToPath(new URL('src/browser/index.ts', import.meta.url)),
      },
      {
        find: '@studyzy/dsh-suggest-prompt/types',
        replacement: fileURLToPath(new URL('src/types.ts', import.meta.url)),
      },
      {
        find: '@studyzy/dsh-suggest-prompt',
        replacement: fileURLToPath(new URL('src/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    // `@testing-library/react` needs React's test build (`act`); an inherited
    // NODE_ENV=production resolves `react-dom/test-utils` to its production
    // entry, where `act` is absent and every render throws.
    env: { NODE_ENV: 'test' },
    include: ['tests/**/*.spec.ts', 'tests/**/*.spec.tsx'],
    exclude: ['**/provider.e2e.ts', '**/tests/e2e/**'],
    // The published dsh-client-* packages ship CSS modules (e.g. primitives'
    // StateDot.module.css); jsdom cannot import them as raw Node files. Inline
    // the published client dependencies so Vitest's pipeline (CSS modules as
    // identity class maps) applies to their bundled output too.
    css: true,
    server: {
      deps: {
        // Inline every dependency. The testkit's built barrel reaches a mixed
        // peer chain (an old dsh-agent via dsh-agent-loop, plus old tool and
        // prompt packages); externalized peers are loaded by Node and fail on
        // the removed `dsh-llm/brand` outlet, so the whole chain must go
        // through Vite's transform + the alias above. Targeted inline patterns
        // leave some of those peers externalized.
        inline: true,
      },
    },
  },
})
