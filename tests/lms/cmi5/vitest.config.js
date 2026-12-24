import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['tests/lms/cmi5/scenarios/**/*.test.js'],
        globalSetup: ['tests/lms/cmi5/global-setup.mjs'],
        pool: 'forks',
        maxWorkers: 3,
        testTimeout: 120000,
        hookTimeout: 60000,
        // A test that only passes sometimes is a finding, not something to hide
        retry: 0
    }
});
