import { defineConfig } from 'vitest/config';

// Needs a running LMS: see tests/lms/README.md
export default defineConfig({
    test: {
        include: ['tests/lms/**/*.lms.test.js'],
        testTimeout: 180000,
        hookTimeout: 60000,
        reporters: ['verbose']
    }
});
