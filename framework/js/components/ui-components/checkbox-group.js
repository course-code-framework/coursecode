/**
 * @file checkbox-group.js
 * @description Handles a group of checkboxes, aggregating their values and emitting change events.
 */

export const schema = {
    type: 'checkbox-group',
    description: 'Group of checkboxes with aggregated value tracking',
    // Markup contract (see COURSE_AUTHORING_GUIDE.md "Checkbox Group"): each option is a
    // <label class="checkbox-option"> holding the input, then an empty
    // span.checkbox-custom (the visible box; the native input is hidden), then
    // span.checkbox-label (the accessible name).
    example: `<div data-component="checkbox-group" class="checkbox-group" role="group" aria-label="Topics">
  <label class="checkbox-option">
    <input type="checkbox" name="topics" value="html" checked>
    <span class="checkbox-custom" aria-hidden="true"></span>
    <span class="checkbox-label">HTML &amp; CSS</span>
  </label>
  <label class="checkbox-option">
    <input type="checkbox" name="topics" value="js">
    <span class="checkbox-custom" aria-hidden="true"></span>
    <span class="checkbox-label">JavaScript</span>
  </label>
  <label class="checkbox-option">
    <input type="checkbox" name="topics" value="a11y">
    <span class="checkbox-custom" aria-hidden="true"></span>
    <span class="checkbox-label">Accessibility</span>
  </label>
</div>`,
    properties: {},
    structure: {
        container: '[data-component="checkbox-group"]',
        children: {
            checkbox: { selector: 'input[type="checkbox"]', required: true, minItems: 1 }
        }
    }
};

export const metadata = {
    category: 'ui-component',
    cssFile: 'components/checkbox-group.css',
    engagementTracking: null,
    emitsEvents: ['checkbox-group:change']
};

import { logger } from '../../utilities/logger.js';

export function init(element) {
    if (!element) {
        logger.fatal('CheckboxGroup: Container element is required', { domain: 'ui', operation: 'initCheckboxGroup' });
        return;
    }

    const checkboxes = element.querySelectorAll('input[type="checkbox"]');

    if (checkboxes.length === 0) {
        logger.fatal('CheckboxGroup: No checkbox inputs found in container', { domain: 'ui', operation: 'initCheckboxGroup' });
        return;
    }

    const handleChange = () => {
        const checked = Array.from(checkboxes).filter(cb => cb.checked);
        const values = checked.map(cb => cb.value);
        
        // Try to find labels. 
        // 1. Look for .checkbox-label inside the closest .checkbox-option (Framework convention)
        // 2. Look for associated <label> (Standard HTML)
        // 3. Use value
        const labels = checked.map(cb => {
            const option = cb.closest('.checkbox-option');
            if (option) {
                const labelEl = option.querySelector('.checkbox-label');
                if (labelEl) return labelEl.textContent;
            }
            if (cb.labels && cb.labels.length > 0) return cb.labels[0].textContent;
            return cb.value;
        });

        const event = new CustomEvent('checkbox-group:change', {
            bubbles: true,
            detail: {
                values: values,
                labels: labels,
                count: checked.length,
                // Helper for simple display
                value: labels.join(', ') 
            }
        });
        element.dispatchEvent(event);
    };

    checkboxes.forEach(cb => {
        cb.addEventListener('change', handleChange);
    });

    return {
        destroy: () => {
            checkboxes.forEach(cb => {
                cb.removeEventListener('change', handleChange);
            });
        }
    };
}
