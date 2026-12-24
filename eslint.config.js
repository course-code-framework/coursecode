import globals from 'globals';

export default [
    {
        ignores: [
            'dist/**',
            'framework/dist/**',
            'node_modules/**',
            'coverage/**',
            'tests/lms/**/.work/**',
            '*.min.js',
            '**/vendor/**',
            'docs/**',
            'template/**'  // Template has its own eslint config
        ]
    },
    {
        // Build scripts and configs can use console.log for progress output
        files: ['vite.framework-dev.config.js', 'eslint.config.js', 'lib/**/*.js', 'bin/**/*.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: {
                ...globals.node
            }
        },
        rules: {
            'no-undef': 'error',
            'no-console': 'off',
            'semi': ['error', 'always'],
            'quotes': ['error', 'single', { avoidEscape: true }],
            'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }]
        }
    },
    {
        // Preview player code, and code that Node passes to a page to evaluate
        files: ['lib/stub-player/**/*.js', 'lib/proxy-templates/**/*.js', 'lib/headless-browser.js', 'lib/mcp-server.js'],
        languageOptions: {
            globals: {
                ...globals.browser,
                pipwerks: 'readonly'
            }
        }
    },
    {
        // Framework browser code
        files: ['framework/**/*.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: {
                ...globals.browser,
                // Injected at build time by Vite `define`
                __DEV__: 'readonly',
                __BUILD_TIMESTAMP__: 'readonly',
                // Loaded by the SCORM wrapper script
                pipwerks: 'readonly'
            }
        },
        rules: {
            'no-undef': 'error',
            'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
            'no-console': ['error', { allow: ['warn', 'error'] }],
            'semi': ['error', 'always'],
            'quotes': ['error', 'single', { avoidEscape: true }]
        }
    },
    {
        // Narration scripts run in Node
        files: ['framework/scripts/**/*.js'],
        languageOptions: {
            globals: {
                ...globals.node
            }
        }
    }
];
