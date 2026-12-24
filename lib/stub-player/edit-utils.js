/**
 * stub-player/edit-utils.js - Shared editing utilities
 * 
 * Provides reusable edit form rendering and save logic for both
 * standalone interactions and assessment questions.
 */

/**
 * Escape HTML entities for safe rendering in form values
 */
export function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Form controls carry the path of the value they edit in `data-path`
 * (e.g. "choices[0].text"); saveItemEdits() sends only the changed ones.
 */

/**
 * Render an edit form for an interaction or question
 * Now schema-aware when a schema is provided
 * @param {Object} item - The interaction or question object with type
 * @param {Object|null} schema - Optional schema for the interaction type
 * @returns {string} HTML string for the edit form
 */
export function renderEditForm(item, schema = null) {
    let html = '<div class="edit-form">';

    // If no schema provided, fall back to legacy hardcoded rendering
    if (!schema) {
        return renderLegacyEditForm(item);
    }

    const props = schema.properties || {};
    // schema.extends contains base properties directly (not nested under .properties)
    const baseProps = schema.extends || {};
    const allProps = { ...baseProps, ...props };

    // Priority order for common fields
    const priorityFields = ['label', 'prompt', 'correctAnswer'];
    const sortedKeys = [
        ...priorityFields.filter(k => k in allProps),
        ...Object.keys(allProps).filter(k => !priorityFields.includes(k) && !['id'].includes(k))
    ];

    for (const propName of sortedKeys) {
        const propDef = allProps[propName];
        // Handle zones/dropZones naming mismatch between schema and data
        let value = item[propName];
        let path = propName;
        if (propName === 'dropZones' && value === undefined && item.zones) {
            value = item.zones; // Fallback to zones if dropZones not found
            path = 'zones';
        }
        const isPresent = value !== undefined && value !== null;

        // Skip non-editable or complex nested types for now
        if (propDef.type === 'object') continue;
        // The choices editor marks the correct answer
        if (propName === 'correctAnswer' && Array.isArray(item.choices)) continue;

        const requiredIndicator = propDef.required ? '<span class="required-indicator" title="Required">*</span>' : '';
        const tooltip = propDef.description ? ` title="${escapeHtml(propDef.description)}"` : '';
        const label = formatLabel(propName);

        html += `<div class="edit-field"${tooltip}>`;
        html += `<label>${label}${requiredIndicator}</label>`;

        // Render appropriate input based on type
        if (propDef.type === 'boolean') {
            const checked = value === true || value === 'true';
            html += `<select name="${propName}" data-path="${path}">
                <option value="true" ${checked ? 'selected' : ''}>True</option>
                <option value="false" ${!checked ? 'selected' : ''}>False</option>
            </select>`;
        } else if (propDef.enum) {
            html += `<select name="${propName}" data-path="${path}">`;
            for (const opt of propDef.enum) {
                html += `<option value="${escapeHtml(opt)}" ${value === opt ? 'selected' : ''}>${escapeHtml(opt)}</option>`;
            }
            html += '</select>';
        } else if (propDef.type === 'array') {
            // Special handling for common array types
            if (propName === 'choices' && Array.isArray(value)) {
                html += renderChoicesEditor(item);
            } else if (propName === 'pairs' && Array.isArray(value)) {
                html += renderPairsEditor(value);
            } else if (propName === 'items' && Array.isArray(value)) {
                html += renderItemsEditor(value);
            } else if ((propName === 'zones' || propName === 'dropZones') && Array.isArray(value)) {
                html += renderZonesEditor(value, path);
            } else if (propName === 'scale' && Array.isArray(value)) {
                html += renderScaleEditor(value);
            } else if (propName === 'questions' && Array.isArray(value)) {
                html += renderSubQuestionsEditor(value);
            } else {
                // Generic array display
                html += `<textarea name="${propName}" rows="3" readonly>${escapeHtml(JSON.stringify(value, null, 2))}</textarea>`;
            }
        } else if (propName === 'template') {
            // Fill-in-the-blank template with syntax helper
            html += `<textarea name="${propName}" data-path="${path}" rows="3">${escapeHtml(value)}</textarea>`;
            html += '<div class="template-syntax-help">Use <code>{{answer}}</code> for single blank or <code>{{1:answer}}</code> for multiple blanks</div>';
        } else if (propName === 'prompt' || propDef.multiline) {
            html += `<textarea name="${propName}" data-path="${path}" rows="2">${escapeHtml(value)}</textarea>`;
        } else if (propDef.type === 'number') {
            html += `<input type="number" step="any" name="${propName}" data-path="${path}" value="${isPresent ? escapeHtml(value) : ''}" />`;
        } else {
            html += `<input type="text" name="${propName}" data-path="${path}" value="${escapeHtml(value)}" />`;
        }

        html += '</div>';
    }

    html += `<div class="edit-actions">
        <button class="edit-save-btn">💾 Save</button>
        <button class="edit-cancel-btn">Cancel</button>
    </div>`;

    html += '</div>';
    return html;
}

/**
 * Format a camelCase property name as a human-readable label
 */
function formatLabel(propName) {
    return propName
        .replace(/([A-Z])/g, ' $1')
        .replace(/^./, s => s.toUpperCase())
        .trim();
}

/**
 * Render choices editor for multiple-choice questions. Multi-select questions
 * mark each correct choice; single-select ones name it in correctAnswer.
 */
function renderChoicesEditor({ choices, correctAnswer, multiple }) {
    const usesFlags = multiple === true || correctAnswer === undefined || correctAnswer === null;
    const inputType = multiple === true ? 'checkbox' : 'radio';
    let html = '<div class="edit-choices">';
    for (let i = 0; i < choices.length; i++) {
        const c = choices[i];
        const isCorrect = usesFlags ? c.correct === true : c.value === correctAnswer;
        const path = usesFlags ? `choices[${i}].correct` : 'correctAnswer';
        html += `<div class="edit-choice" data-index="${i}">
            <input type="${inputType}" name="correctChoice" data-path="${path}" value="${escapeHtml(c.value)}" ${isCorrect ? 'checked' : ''} />
            <span class="choice-value">${escapeHtml(c.value)}:</span>
            <input type="text" name="choice-${i}" data-path="choices[${i}].text" value="${escapeHtml(c.text)}" class="choice-text" />
        </div>`;
    }
    html += '</div>';
    return html;
}

/**
 * Render pairs editor for matching questions
 */
function renderPairsEditor(pairs) {
    let html = '<div class="edit-pairs">';
    for (let i = 0; i < pairs.length; i++) {
        const p = pairs[i];
        html += `<div class="edit-pair" data-index="${i}">
            <input type="text" name="pair-text-${i}" data-path="pairs[${i}].text" value="${escapeHtml(p.text)}" placeholder="Item" />
            <span class="pair-arrow">→</span>
            <input type="text" name="pair-match-${i}" data-path="pairs[${i}].match" value="${escapeHtml(p.match)}" placeholder="Match" />
        </div>`;
    }
    html += '</div>';
    return html;
}

/** Path of the visible text of a list entry: the entry itself, or its first known text key */
function textPath(entry, path, keys) {
    if (entry === null || typeof entry !== 'object') return path;
    return `${path}.${keys.find(key => key in entry) || keys[0]}`;
}

function textOf(entry, keys) {
    if (entry === null || typeof entry !== 'object') return entry;
    return entry[keys.find(key => key in entry)];
}

/**
 * Render items editor for drag-drop/sequencing
 */
function renderItemsEditor(items) {
    const keys = ['text', 'content', 'label'];
    let html = '<div class="edit-items">';
    for (let i = 0; i < items.length; i++) {
        html += `<div class="edit-item" data-index="${i}">
            <span class="item-index">${i + 1}.</span>
            <input type="text" name="item-${i}" data-path="${textPath(items[i], `items[${i}]`, keys)}" value="${escapeHtml(textOf(items[i], keys))}" />
        </div>`;
    }
    html += '</div>';
    return html;
}

/**
 * Render zones editor for drag-drop questions
 */
function renderZonesEditor(zones, path) {
    const keys = ['label', 'text'];
    let html = '<div class="edit-zones">';
    for (let i = 0; i < zones.length; i++) {
        const zone = zones[i];
        const zonePath = `${path}[${i}]`;
        const idInput = zone && typeof zone === 'object'
            ? `<input type="text" name="zone-id-${i}" data-path="${zonePath}.id" value="${escapeHtml(zone.id)}" placeholder="Zone ID" class="zone-id" />`
            : '';
        html += `<div class="edit-zone" data-index="${i}">
            ${idInput}
            <input type="text" name="zone-label-${i}" data-path="${textPath(zone, zonePath, keys)}" value="${escapeHtml(textOf(zone, keys))}" placeholder="Zone Label" class="zone-label" />
        </div>`;
    }
    html += '</div>';
    return html;
}

/**
 * Render scale editor for likert questions
 */
function renderScaleEditor(scale) {
    const keys = ['text', 'label'];
    let html = '<div class="edit-scale">';
    for (let i = 0; i < scale.length; i++) {
        const point = scale[i];
        html += `<div class="edit-scale-point" data-index="${i}">
            <input type="text" name="scale-value-${i}" data-path="scale[${i}].value" value="${escapeHtml(point.value)}" class="scale-value" />
            <input type="text" name="scale-label-${i}" data-path="${textPath(point, `scale[${i}]`, keys)}" value="${escapeHtml(textOf(point, keys))}" class="scale-label" placeholder="Label" />
        </div>`;
    }
    html += '</div>';
    return html;
}

/**
 * Render sub-questions editor for likert (multi-statement)
 */
function renderSubQuestionsEditor(questions) {
    let html = '<div class="edit-subquestions">';
    for (let i = 0; i < questions.length; i++) {
        html += `<div class="edit-subquestion" data-index="${i}">
            <span class="subq-index">${i + 1}.</span>
            <input type="text" name="subq-${i}" data-path="${textPath(questions[i], `questions[${i}]`, ['text'])}" value="${escapeHtml(textOf(questions[i], ['text']))}" />
        </div>`;
    }
    html += '</div>';
    return html;
}

/**
 * Legacy fallback for when no schema is available
 */
function renderLegacyEditForm(item) {
    let html = '<div class="edit-form">';

    // Label field
    if (item.label !== undefined) {
        html += `<div class="edit-field">
            <label>Label</label>
            <input type="text" name="label" data-path="label" value="${escapeHtml(item.label)}" />
        </div>`;
    }

    // Prompt field
    if (item.prompt !== undefined) {
        html += `<div class="edit-field">
            <label>Prompt</label>
            <textarea name="prompt" data-path="prompt" rows="2">${escapeHtml(item.prompt)}</textarea>
        </div>`;
    }

    // Correct answer field (for T/F, text input, numeric - not MC)
    if (item.correctAnswer !== undefined && !Array.isArray(item.choices)) {
        if (item.type === 'true-false') {
            const isTrue = item.correctAnswer === true || item.correctAnswer === 'true';
            html += `<div class="edit-field">
                <label>Correct Answer</label>
                <select name="correctAnswer" data-path="correctAnswer">
                    <option value="true" ${isTrue ? 'selected' : ''}>True</option>
                    <option value="false" ${!isTrue ? 'selected' : ''}>False</option>
                </select>
            </div>`;
        } else {
            html += `<div class="edit-field">
                <label>Correct Answer</label>
                <input type="text" name="correctAnswer" data-path="correctAnswer" value="${escapeHtml(item.correctAnswer)}" />
            </div>`;
        }
    }

    // Choices field (for multiple-choice)
    if (item.choices && item.choices.length > 0) {
        html += '<div class="edit-field"><label>Choices</label>';
        html += renderChoicesEditor(item);
        html += '</div>';
    }

    // Pairs field (for matching)
    if (item.pairs && item.pairs.length > 0) {
        html += '<div class="edit-field"><label>Pairs</label>';
        html += renderPairsEditor(item.pairs);
        html += '</div>';
    }

    html += `<div class="edit-actions">
        <button class="edit-save-btn">💾 Save</button>
        <button class="edit-cancel-btn">Cancel</button>
    </div>`;

    html += '</div>';
    return html;
}

/**
 * Collect the values the author changed in an edit form
 * @param {Element} form - The form DOM element
 * @returns {Object<string, *>} New values by path; null means the field was cleared
 */
export function collectEdits(form) {
    const edits = {};
    for (const control of form.querySelectorAll('[data-path]')) {
        const { path } = control.dataset;
        if (control.type === 'radio' || control.type === 'checkbox') {
            if (control.checked === control.defaultChecked) continue;
            if (path !== 'correctAnswer') edits[path] = control.checked;
            else if (control.checked) edits[path] = control.value;
        } else if (control.tagName === 'SELECT') {
            const initial = [...control.options].find(option => option.defaultSelected) || control.options[0];
            if (control.value === initial?.value) continue;
            const isBoolean = control.value === 'true' || control.value === 'false';
            edits[path] = isBoolean ? control.value === 'true' : control.value;
        } else if (control.value !== control.defaultValue) {
            if (control.type === 'number') edits[path] = control.value === '' ? null : Number(control.value);
            else edits[path] = control.value;
        }
    }
    return edits;
}

/**
 * Save edits by posting to the server
 * @param {string} endpoint - API endpoint (e.g., '/__edit-interaction')
 * @param {Element} form - The form DOM element
 * @param {string} slideId - Slide identifier
 * @param {string} itemId - Interaction or question ID
 * @returns {Promise<boolean>} Success status
 */
export async function saveItemEdits(endpoint, form, slideId, itemId) {
    const edits = collectEdits(form);
    if (Object.keys(edits).length === 0) return true;

    try {
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ slideId, interactionId: itemId, edits })
        });

        if (!res.ok) {
            const data = await res.json();
            console.error('Edit failed:', data.error);
            alert('Failed to save: ' + (data.error || 'Unknown error'));
            return false;
        }
        return true;
    } catch (err) {
        console.error('Edit error:', err);
        alert('Error saving edits: ' + err.message);
        return false;
    }
}
