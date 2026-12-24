// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../framework/js/components/ui-components/modal.js', () => ({ show: vi.fn(), hide: vi.fn() }));
vi.mock('../../../framework/js/utilities/view-manager.js', () => ({ createViewManager: vi.fn() }));
vi.mock('../../../framework/js/utilities/icons.js', () => ({ iconManager: { getIcon: () => '' } }));

import { summarizeQuestion } from '../../../framework/js/assessment/AssessmentUI.js';

describe('review list question summary', () => {
    it('never cuts through markup', () => {
        const prompt = `${'x'.repeat(55)} <strong class="very-long-class">bold</strong> & more`;
        expect(summarizeQuestion({ prompt })).toBe(`${'x'.repeat(55)} bold...`);
    });

    it('escapes text that looks like markup', () => {
        expect(summarizeQuestion({ prompt: 'What does &lt;b&gt; do?' })).toBe('What does &lt;b&gt; do?');
    });

    it('shows inline fill-in questions by their sentence', () => {
        expect(summarizeQuestion({ template: 'Paris is in {{country}}.' })).toBe('Paris is in ___.');
    });
});
