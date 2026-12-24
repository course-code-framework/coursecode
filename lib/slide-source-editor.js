/**
 * Slide Source Editor
 * 
 * Pure functions for editing content inside slide .js source files and theme.css.
 * Locates values with the JS parser and replaces only their source text.
 * No HTTP concerns — takes inputs, returns results or throws.
 * 
 * For config-object edits (course-config.js), use course-writer.js instead.
 */

import fs from 'fs';
import path from 'path';
import { resolveWithinRoot, escapeTemplateLiteral } from './project-utils.js';
import { setThemeToken } from './theme-css.js';
import {
    createVariableResolver, findExportedConst, getTemplatesVersion, locateAttributes, locateTemplates, parseElements,
    parseModule, parseOpeningTag,
    propertyName, scanCode, walkNodes
} from './course-parser.js';
import { applyEdits, insertionEdits, removalEdit, replacementEdit } from './course-writer.js';

/**
 * Resolve a request-supplied slide source file, confined to <course>/slides.
 * @param {string} coursePath - Course directory
 * @param {string} relativeFile - e.g. 'intro.js' (may include subdirectories)
 * @returns {string} Absolute path inside the slides directory
 * @throws {Error} If the path escapes the slides dir or isn't a .js file
 */
export function resolveSlideSourcePath(coursePath, relativeFile) {
    if (typeof relativeFile !== 'string' || !relativeFile) {
        throw new Error('Invalid slide file');
    }
    const slidesDir = path.join(coursePath, 'slides');
    let filePath;
    try {
        filePath = resolveWithinRoot(slidesDir, relativeFile);
    } catch {
        throw new Error(`Invalid slide file path: ${relativeFile}`);
    }
    if (filePath === path.resolve(slidesDir) || path.extname(filePath).toLowerCase() !== '.js') {
        throw new Error(`Invalid slide file path: ${relativeFile}`);
    }
    return filePath;
}

// =============================================================================
// THEME EDITING
// =============================================================================

/**
 * Edit or reset a both-modes CSS custom property on :root in theme.css.
 *
 * Parses theme.css with PostCSS (theme-css.js setThemeToken), so commented-out
 * examples and dark-mode blocks are never edited. Palette colors are written
 * as their `--brand-<name>` input; an existing legacy `--palette-<name>`
 * declaration on :root is updated in place instead.
 *
 * @param {string} coursePath - Path to course directory
 * @param {string} token - CSS custom property name (e.g., '--brand-blue')
 * @param {string|null} value - New value, or null/empty to reset (remove)
 * @returns {{ action: 'updated'|'reset' }}
 */
export function editThemeToken(coursePath, token, value) {
    if (!token) throw new Error('Missing required field: token');

    const themePath = path.join(coursePath, 'theme.css');
    const content = fs.existsSync(themePath) ? fs.readFileSync(themePath, 'utf-8') : '';
    const result = setThemeToken(content, token, value);

    fs.writeFileSync(themePath, result.css, 'utf-8');
    return { action: result.action };
}

// =============================================================================
// ASSESSMENT EDITING
// =============================================================================

/**
 * Edit a field in an assessment's settings block
 * @param {string} coursePath - Path to course directory
 * @param {string} assessmentId - Assessment slide ID
 * @param {string} field - Settings field name
 * @param {*} value - New value
 */
export function editAssessmentSetting(coursePath, assessmentId, field, value) {
    if (!assessmentId || !field || value === undefined) {
        throw new Error('Missing required fields: assessmentId, field, value');
    }

    const filePath = resolveSlideSourcePath(coursePath, `${assessmentId}.js`);
    if (!fs.existsSync(filePath)) {
        throw new FileNotFoundError(`Assessment file not found: ${assessmentId}.js`);
    }

    const source = fs.readFileSync(filePath, 'utf-8');
    const { ast, resolve, objects } = parseConfigObjects(source, filePath);
    const owner = objects.find(object => getProperty(object, 'id') && getProperty(object, 'settings')) ||
        objects.find(object => getProperty(object, 'settings'));
    const settings = owner && resolve(getProperty(owner, 'settings').value);
    if (!owner) {
        const config = findExportedConst(ast, 'config');
        if (config?.type === 'ObjectExpression') {
            const edits = insertionEdits(source, config, [['settings', { [field]: coerceValue(value, null, true) }]]);
            fs.writeFileSync(filePath, applyEdits(source, edits), 'utf-8');
            return;
        }
    }
    if (settings?.type !== 'ObjectExpression') {
        throw new Error('No settings block found in assessment config');
    }

    const property = getProperty(settings, field);
    const typedValue = coerceValue(value, property && resolve(property.value), true);
    const edits = property
        ? [replaceValueEdit(source, resolve(property.value), field, typedValue)]
        : insertionEdits(source, settings, [[field, typedValue]]);
    fs.writeFileSync(filePath, applyEdits(source, edits), 'utf-8');
}

// =============================================================================
// INTERACTION EDITING
// =============================================================================

const STRING_FIELDS = ['prompt', 'label', 'template'];
const VALUE_FIELDS = ['correctAnswer', 'tolerance', 'correctValue'];

/**
 * Edit a field in an interaction config block within a slide file
 * @param {string} coursePath - Path to course directory
 * @param {string} slideId - Slide ID
 * @param {string} interactionId - Interaction ID
 * @param {string} field - Field name (supports 'choices[N].prop' syntax)
 * @param {*} value - New value
 */
export function editInteractionField(coursePath, slideId, interactionId, field, value) {
    if (!slideId || !interactionId || !field || value === undefined) {
        throw new Error('Missing required fields: slideId, interactionId, field, value');
    }
    if (!STRING_FIELDS.includes(field) && !VALUE_FIELDS.includes(field) && !/^choices\[\d+\]\.\w+$/.test(field)) {
        throw new Error(`Unrecognized interaction field: ${field}`);
    }
    editInteractionFields(coursePath, slideId, interactionId, { [field]: value });
}

/**
 * Edit several fields of an interaction or assessment question. Either all
 * of them are saved or none.
 * @param {string} coursePath - Path to course directory
 * @param {string} slideId - Slide ID
 * @param {string} interactionId - Interaction or question ID
 * @param {Object<string, *>} edits - Values by field path, e.g. { 'choices[0].text': 'Yes' }.
 *   null removes an optional field.
 */
export function editInteractionFields(coursePath, slideId, interactionId, edits) {
    if (!slideId || !interactionId || !edits || typeof edits !== 'object' || Array.isArray(edits)) {
        throw new Error('Missing required fields: slideId, interactionId, edits');
    }

    const filePath = resolveSlideSourcePath(coursePath, `${slideId}.js`);
    if (!fs.existsSync(filePath)) {
        throw new FileNotFoundError(`Slide file not found: ${slideId}.js`);
    }

    let source = fs.readFileSync(filePath, 'utf-8');
    for (const [field, value] of Object.entries(edits)) {
        const { resolve, resolveOwned, objects, configs } = parseConfigObjects(source, filePath);
        const hasId = object => {
            const id = getProperty(object, 'id')?.value;
            return id && literalValue(resolve(id)) === interactionId;
        };
        // A choice, item or zone may share the interaction's id
        const config = configs.find(hasId) ||
            objects.find(object => hasId(object) && (getProperty(object, 'type') || getProperty(object, 'prompt'))) ||
            objects.find(hasId);
        if (!config) {
            throw new FileNotFoundError(`Interaction not found: ${interactionId}`);
        }
        source = applyEdits(source, fieldEdits(source, resolveOwned, config, field, value));
    }
    fs.writeFileSync(filePath, source, 'utf-8');
}

/** Edits that set one field path of a config object */
function fieldEdits(source, resolve, config, field, value) {
    if (!/^[a-zA-Z_$][\w$]*(?:\[\d+\]|\.[a-zA-Z_$][\w$]*)*$/.test(field) || /\b(?:__proto__|prototype|constructor)\b/.test(field)) {
        throw new Error(`Unrecognized interaction field: ${field}`);
    }
    const parts = field.match(/\[\d+\]|[\w$]+/g);
    const lastPart = parts.pop();

    let node = config;
    for (const part of parts) node = resolve(getMember(node, part, field));

    if (lastPart.startsWith('[')) {
        const item = resolve(getMember(node, lastPart, field));
        return [replaceValueEdit(source, item, field, coerceValue(value, item))];
    }
    if (node.type !== 'ObjectExpression') {
        throw new Error(`Can't edit ${field}: its value is computed in the slide source`);
    }

    const property = getProperty(node, lastPart);
    if (value === null && lastPart !== 'correctAnswer') {
        return property ? [removalEdit(source, property)] : [];
    }
    const existing = property && resolve(property.value);
    const typedValue = coerceValue(value, existing, VALUE_FIELDS.includes(lastPart));
    return property
        ? [replaceValueEdit(source, existing, field, typedValue)]
        : insertionEdits(source, node, [[lastPart, typedValue]]);
}

/** Value node of an object property (`name`) or array item (`[0]`) */
function getMember(node, part, field) {
    if (part.startsWith('[')) {
        const index = Number(part.slice(1, -1));
        if (node.type === 'ArrayExpression' && node.elements.slice(0, index + 1).every(item => item?.type !== 'SpreadElement') &&
            node.elements[index]) {
            return node.elements[index];
        }
    } else if (node.type === 'ObjectExpression') {
        const property = getProperty(node, part);
        if (property) return property.value;
    }
    throw new Error(`Property not found: ${field}`);
}

/**
 * Parse a slide file and list its object literals.
 * `resolve` follows an identifier to the literal it was declared with;
 * `resolveOwned` does so only when nothing else uses that variable, so an edit
 * can't change other interactions. `configs` holds the objects passed directly
 * to a function.
 */
function parseConfigObjects(source, filePath) {
    const ast = parseModule(source);
    if (!ast) throw new Error(`${path.basename(filePath)} has a syntax error. Fix it before editing in the preview.`);

    const resolveVariable = createVariableResolver(ast);
    const uses = new Map();
    const count = (node, amount) => {
        if (node?.type === 'Identifier') uses.set(node.name, (uses.get(node.name) || 0) + amount);
    };
    const createResolver = canFollow => node => {
        const visited = new Set();
        while (node?.type === 'Identifier' && !visited.has(node) && canFollow(node.name)) {
            visited.add(node);
            node = resolveVariable(node.name, node.start) || node;
        }
        return node;
    };
    const resolve = createResolver(() => true);

    const objects = [];
    const configs = [];
    walkNodes(ast, node => {
        count(node, 1);
        if (node.type === 'VariableDeclarator') count(node.id, -1);
        if (node.type === 'Property' && !node.computed) count(node.key, -1);
        if (node.type === 'MemberExpression' && !node.computed) count(node.property, -1);
        if (node.type === 'ObjectExpression') objects.push(node);
        if (node.type === 'CallExpression') {
            const config = resolve(node.arguments[0]);
            if (config?.type === 'ObjectExpression') configs.push(config);
        }
    });
    return { ast, resolve, resolveOwned: createResolver(name => uses.get(name) === 1), objects, configs };
}

function getProperty(object, name) {
    return object.properties.findLast(property => property.kind === 'init' && propertyName(property) === name);
}

/** Value of a literal node, or undefined when it isn't a plain literal */
function literalValue(node) {
    if (node?.type === 'Literal') return node.value;
    if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
    if (node?.type === 'UnaryExpression' && node.operator === '-' && typeof node.argument.value === 'number') return -node.argument.value;
    return undefined;
}

function replaceValueEdit(source, node, field, value) {
    const isStatic = item => item === null || literalValue(item) !== undefined ||
        (item.type === 'ArrayExpression' && item.elements.every(isStatic)) ||
        (item.type === 'ObjectExpression' && item.properties.every(property => property.kind === 'init' && isStatic(property.value)));
    if (!isStatic(node)) {
        throw new Error(`Can't edit ${field}: its value is computed in the slide source`);
    }
    return replacementEdit(source, node, value);
}

/**
 * Form controls send text. Give it the type the value already has in the
 * source; with no such value, `inferType` reads numbers and booleans.
 */
function coerceValue(value, existing, inferType = false) {
    if (typeof value !== 'string') return value;
    const current = literalValue(existing);
    const text = value.trim();
    if (typeof current === 'string') return value;
    if ((typeof current === 'boolean' || inferType) && (text === 'true' || text === 'false')) return text === 'true';
    if ((typeof current === 'number' || inferType) && text !== '' && Number.isFinite(Number(text))) return Number(text);
    if (inferType && text === 'null') return null;
    return value;
}

// =============================================================================
// TEMPLATE CONTENT EDITING
// =============================================================================

/**
 * Edit inner text content of an element within a slide's innerHTML template
 * @param {string} coursePath - Path to course directory
 * @param {string} slideFile - Slide filename (e.g., 'intro.js')
 * @param {string} editPath - Element path within HTML
 * @param {string} newText - New inner text
 * @param {Function} findElementByPath - HTML element path resolver
 * @param {object} [target]
 * @param {string} [target.editSource] - data-edit-source of the clicked element:
 *   the exact file and template, and the version of the source the page shows
 * @param {string} [target.originalText] - Text shown before the edit. Picks the
 *   template when the page was built by a version without data-edit-source.
 * @returns {{ file: string, version: string }} `version` replaces the one in editSource
 */
export function editContent(coursePath, slideFile, editPath, newText, findElementByPath, { originalText, editSource } = {}) {
    if (!(slideFile || editSource) || !editPath || newText === undefined) {
        throw new Error('Missing required fields: slideFile, editPath, newText');
    }

    const { sourceFilePath, sourceContent, templateStart, element } =
        locateEdit(coursePath, slideFile, editPath, findElementByPath, { originalText, editSource });

    const absStart = templateStart + element.innerStart;
    const absEnd = templateStart + element.innerEnd;
    const originalContent = sourceContent.slice(absStart, absEnd);

    const withIcons = restoreInlineIcons(originalContent, newText);
    if (withIcons !== null) {
        return saveSource(sourceFilePath, sourceContent.slice(0, absStart) + withIcons + sourceContent.slice(absEnd));
    }

    let leadingExpressions = extractLeadingExpressions(originalContent);
    let trailingExpressions = extractTrailingExpressions(originalContent);

    // Reconcile rendered SVG output from iconManager.getIcon() expressions.
    // If the SVG is present in newText → strip it (the source ${...} is preserved).
    // If the SVG is absent → user deleted the icon, so remove the source ${...} too.
    // Only applies to getIcon expressions — literal <svg> in source is left untouched.
    let cleanedText = newText;
    const sourceTextPortion = originalContent.slice(
        leadingExpressions.length,
        originalContent.length - trailingExpressions.length
    );
    const hasLiteralSvg = /<svg\b/i.test(sourceTextPortion);

    if (!hasLiteralSvg && leadingExpressions && /\bgetIcon\b/.test(leadingExpressions)) {
        const svgMatch = cleanedText.match(/^(\s*<svg\b[^>]*>[\s\S]*?<\/svg>\s*)+/i);
        if (svgMatch) {
            cleanedText = cleanedText.slice(svgMatch[0].length);
        } else {
            leadingExpressions = '';
        }
    }
    if (!hasLiteralSvg && trailingExpressions && /\bgetIcon\b/.test(trailingExpressions)) {
        const svgMatch = cleanedText.match(/(\s*<svg\b[^>]*>[\s\S]*?<\/svg>\s*)+$/i);
        if (svgMatch) {
            cleanedText = cleanedText.slice(0, -svgMatch[0].length);
        } else {
            trailingExpressions = '';
        }
    }

    // newText is user-edited text spliced into a JS template literal — escape
    // it so backticks, backslashes or `${` can't end the literal / run code.
    const finalContent = leadingExpressions + escapeTemplateLiteral(cleanedText) + trailingExpressions;
    return saveSource(sourceFilePath, sourceContent.slice(0, absStart) + finalContent + sourceContent.slice(absEnd));
}

/**
 * Edit an element's tag and classes within a slide's innerHTML template
 * @param {string} coursePath - Path to course directory
 * @param {string} slideFile - Slide filename
 * @param {string} editPath - Element path within HTML
 * @param {string} newTag - New HTML tag name
 * @param {string} [newClasses] - New CSS classes
 * @param {Function} findElementByPath - HTML element path resolver
 * @param {object} [target] - originalText and editSource as for editContent, and
 *   `shownClasses`: the classes the author started from, which can include ones
 *   that scripts added to the page and that don't belong in the source
 * @returns {{ file: string, version: string, movedPaths: Object<string, string> }}
 *   `movedPaths`: new edit path of every element in the template whose path changed
 */
export function editTag(coursePath, slideFile, editPath, newTag, newClasses, findElementByPath, { originalText, editSource, shownClasses } = {}) {
    if (!(slideFile || editSource) || !editPath || !newTag) {
        throw new Error('Missing required fields: slideFile, editPath, newTag');
    }

    if (typeof newTag !== 'string' || !/^[a-zA-Z][a-zA-Z0-9-]*$/.test(newTag)) {
        throw new Error(`Invalid tag name: ${newTag}`);
    }
    if (newClasses != null && (typeof newClasses !== 'string' || /["<>`\\]|\$\{/.test(newClasses))) {
        throw new Error('Invalid class list');
    }

    const VOID_ELEMENTS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'area', 'base', 'col', 'embed', 'source', 'track', 'wbr']);
    if (VOID_ELEMENTS.has(newTag.toLowerCase())) {
        throw new Error(`Cannot change to void element <${newTag}>. Void elements cannot contain content.`);
    }

    const { sourceFilePath, sourceContent, templateStart, templateContent, element } =
        locateEdit(coursePath, slideFile, editPath, findElementByPath, { originalText, editSource });

    const origOpeningTag = templateContent.slice(element.startOffset, element.innerStart);
    const { attrString, attrMask } = parseOpeningTag(origOpeningTag);

    // Keep every other attribute exactly as the author wrote it
    let attributes = attrString;
    const classAttr = locateAttributes(attrMask).find(attr => attr.name.toLowerCase() === 'class');
    if (classAttr) {
        attributes = attrString.slice(0, classAttr.start).trimEnd() + attrString.slice(classAttr.end);
    }
    const classes = mergeClasses(element.className, newClasses, shownClasses);
    const newOpeningTag = `<${newTag}${classes ? ` class="${classes}"` : ''}${attributes.trimEnd()}>`;
    const newElement = `${newOpeningTag}${templateContent.slice(element.innerStart, element.innerEnd)}</${newTag}>`;

    const newTemplate = templateContent.slice(0, element.startOffset) + newElement + templateContent.slice(element.endOffset);
    const result = saveSource(sourceFilePath,
        sourceContent.slice(0, templateStart) + newTemplate + sourceContent.slice(templateStart + templateContent.length));

    // Paths are made of tags and first classes, so siblings and children move too
    const movedPaths = {};
    const after = parseElements(newTemplate);
    parseElements(templateContent).forEach(({ path: before }, index) => {
        if (after[index] && after[index].path !== before) movedPaths[before] = after[index].path;
    });
    return { ...result, movedPaths };
}

// =============================================================================
// TEMPLATE EXPRESSION EXTRACTION (brace-balanced)
// =============================================================================

/**
 * Extract consecutive leading ${...} expressions (with surrounding whitespace).
 * Uses brace-balanced parsing to handle nested braces inside expressions
 * like ${fn({ key: 'val' })}.
 */
function extractLeadingExpressions(content) {
    let end = 0;
    for (const expression of findExpressions(content)) {
        if (content.slice(end, expression.start).trim()) break;
        end = expression.end;
    }
    return end === 0 ? '' : content.slice(0, end + content.slice(end).match(/^\s*/)[0].length);
}

/**
 * Extract consecutive trailing ${...} expressions (with surrounding whitespace).
 */
function extractTrailingExpressions(content) {
    let start = content.length;
    for (const expression of findExpressions(content).reverse()) {
        if (content.slice(expression.end, start).trim()) break;
        start = expression.start;
    }
    return start === content.length ? '' : content.slice(content.slice(0, start).trimEnd().length);
}

/**
 * Rebuild text that has iconManager.getIcon() expressions between words, where
 * the page shows rendered SVGs. Returns null when that doesn't apply.
 */
function restoreInlineIcons(original, newText) {
    const icons = findExpressions(original).map(({ start, end }) => original.slice(start, end));
    const textAround = original.slice(
        extractLeadingExpressions(original).length,
        original.length - extractTrailingExpressions(original).length
    );
    if (!textAround.includes('${') || /<svg\b/i.test(original) || !icons.every(icon => /\bgetIcon\b/.test(icon))) return null;

    const texts = newText.split(/<svg\b[^>]*>[\s\S]*?<\/svg>/i);
    if (texts.length !== icons.length + 1) return null;
    return texts.map((text, index) => escapeTemplateLiteral(text) + (icons[index] ?? '')).join('');
}

/** Offsets of the top-level ${...} expressions in template literal source */
function findExpressions(content) {
    const expressions = [];
    for (let i = 0; i < content.length; i++) {
        if (content[i] === '\\') {
            i++;
        } else if (content[i] === '$' && content[i + 1] === '{') {
            const close = scanCode(content, i + 2);
            if (close === -1) break;
            expressions.push({ start: i, end: close + 1 });
            i = close;
        }
    }
    return expressions;
}

// =============================================================================
// HELPERS
// =============================================================================

/** Read the slide source and find the element that was clicked in it */
function locateEdit(coursePath, slideFile, editPath, findElementByPath, { originalText, editSource }) {
    let templateIndex = null;
    let version = null;
    if (editSource) {
        const match = typeof editSource === 'string' && editSource.match(/^([^#]+)#(\d+)@(\w+)$/);
        if (!match) throw new Error('Invalid edit source');
        try {
            slideFile = decodeURIComponent(match[1]);
        } catch {
            throw new Error('Invalid edit source');
        }
        templateIndex = Number(match[2]);
        version = match[3];
    }

    const sourceFilePath = resolveSlideSourcePath(coursePath, slideFile);
    if (!fs.existsSync(sourceFilePath)) {
        throw new FileNotFoundError(`Slide file not found: ${slideFile}`);
    }
    const sourceContent = fs.readFileSync(sourceFilePath, 'utf-8');
    if (version && version !== getTemplatesVersion(sourceContent)) {
        throw new Error(`${slideFile} has changed since this page was built. Wait for the preview to reload, then edit again.`);
    }
    return {
        sourceFilePath,
        sourceContent,
        ...findTemplateElement(sourceContent, editPath, findElementByPath, { originalText, templateIndex })
    };
}

function saveSource(file, source) {
    fs.writeFileSync(file, source, 'utf-8');
    return { file, version: getTemplatesVersion(source) };
}

/**
 * Class list to write to the source. Classes that only scripts added to the page
 * stay out of it; classes that scripts removed from the page stay in.
 */
function mergeClasses(sourceClasses, newClasses, shownClasses) {
    if (typeof shownClasses !== 'string') return newClasses?.trim();
    const split = classes => (classes || '').split(/\s+/).filter(Boolean);
    if (sourceClasses.includes('${')) {
        if (split(newClasses).join(' ') === split(shownClasses).join(' ')) return sourceClasses;
        throw new Error('Code in the slide file sets the classes of this element. Edit the source file instead.');
    }
    const inSource = split(sourceClasses);
    const shown = split(shownClasses);
    const hidden = inSource.filter(name => !shown.includes(name));
    const kept = split(newClasses).filter(name => inSource.includes(name) || !shown.includes(name));
    return [...new Set([...kept, ...hidden])].join(' ');
}

/**
 * Find the element an edit path refers to. Every innerHTML template in a file
 * has its own paths, so a path can match in several of them.
 * @param {string} sourceContent - Full file content
 * @returns {{ templateStart: number, templateContent: string, element: object }}
 */
function findTemplateElement(sourceContent, editPath, findElementByPath, { originalText, templateIndex }) {
    const allTemplates = locateTemplates(sourceContent);
    const isExact = templateIndex !== null;
    const templates = isExact ? allTemplates.slice(templateIndex, templateIndex + 1) : allTemplates;
    if (templates.length === 0) {
        throw new Error('No innerHTML template found in file');
    }

    let matches = templates.map(({ start, end }) => {
        const templateContent = sourceContent.slice(start, end);
        return { templateStart: start, templateContent, element: findElementByPath(templateContent, editPath) };
    }).filter(({ element }) => element);

    // Without an exact template, the text on the page tells which one was clicked
    if (!isExact && typeof originalText === 'string') {
        const sameText = matches.filter(({ element }) => comparableText(element.innerText) === comparableText(originalText));
        if (matches.length > 1 && sameText.length !== 1) {
            throw new Error('This text appears in more than one template in the slide file. Edit the source file instead.');
        }
        if (matches.length === 1 && sameText.length === 0 && isPlainText(matches[0])) {
            throw new Error('This text is not where the slide file says it should be. Edit the source file instead.');
        }
        if (matches.length > 1) matches = sameText;
    }

    const [match] = matches;
    if (!match) {
        throw new FileNotFoundError(`Element not found for path: ${editPath}`);
    }
    if (match.element.innerEnd === null || match.element.unclosed) {
        throw new Error(`<${match.element.tag}> has no closing tag in the slide source. Add one before editing it here.`);
    }
    return match;
}

/** Whether the page must show this element's text exactly as the source has it */
function isPlainText({ templateContent, element }) {
    return element.innerEnd !== null && !/[\\&]|\$\{/.test(templateContent.slice(element.innerStart, element.innerEnd));
}

/** Letters and digits only: entities, escapes and icons differ between source and page */
function comparableText(text) {
    return (text || '').replace(/\$\{[^}]*\}|&#?\w+;/g, '').replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * Custom error for 404-style "not found" cases.
 * Route handlers check `instanceof FileNotFoundError` to send 404 vs 400.
 */
export class FileNotFoundError extends Error {
    constructor(message) {
        super(message);
        this.name = 'FileNotFoundError';
    }
}
