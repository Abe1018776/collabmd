import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  optimizeDeps: {
    include: [
      '@lezer/highlight',
      '@milkdown/crepe',
      '@milkdown/kit/core',
      '@milkdown/kit/preset/commonmark',
      '@milkdown/kit/prose/state',
      '@milkdown/kit/prose/view',
      '@milkdown/kit/utils',
      'diff-match-patch',
    ],
  },
  test: {
    browser: {
      enabled: true,
      headless: true,
      instances: [
        { browser: process.env.COLLABMD_TEST_BROWSER || 'chromium' },
      ],
      provider: playwright({
        // Exercise scrollbar-driven layout changes, including diagram auto-fit.
        launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
      }),
    },
    include: ['tests/browser/**/*.browser.test.js'],
    reporters: process.env.CI ? ['default', 'github-actions'] : ['default'],
  },
});
