/**
 * Course Writer - Unified writing utility for CourseCode
 * 
 * Single write() function handles config-object edit operations:
 * - config: courseConfig properties
 * - slide: slide config in structure array
 * - objective: objective properties
 * - gating: gating conditions
 * 
 * For source-text edits (interactions, assessments, templates),
 * see slide-source-editor.js.
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { parseModule, propertyName } from './course-parser.js';

// =============================================================================
// PUBLIC API
// =============================================================================

// In-memory write mutex to prevent concurrent writes from clobbering each other.
// Each write() call chains onto the previous one, ensuring serial execution.
let _writeQueue = Promise.resolve();
let _configImportVersion = 0;

/**
 * Unified write dispatcher
 * @param {string} coursePath - Path to course directory
 * @param {string} target - What to write: 'config' | 'slide' | 'objective' | 'gating' | 'rename-objective'
 * @param {string} id - Identifier (path for config, slideId for slides, objectiveId, etc.)
 * @param {*} value - New value to set
 * @returns {Promise<{success: boolean, error?: string}>}
 */
export function write(coursePath, target, id, value) {
    const result = _writeQueue.then(() => _doWrite(coursePath, target, id, value));
    // Keep the queue moving even if this write fails
    _writeQueue = result.catch(() => {});
    return result;
}

async function _doWrite(coursePath, target, id, value) {
    try {
        switch (target) {
            case 'config':
                await writeConfig(coursePath, id, value);
                break;
            case 'slide':
                await writeSlideConfig(coursePath, id, value);
                break;
            case 'objective':
                await writeObjective(coursePath, id, value);
                break;
            case 'gating':
                await writeGating(coursePath, id, value);
                break;
            case 'rename-objective':
                await renameObjective(coursePath, id, value);
                break;
            default:
                return { success: false, error: `Unknown target: ${target}` };
        }
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message };
    }
}


// =============================================================================
// TARGET HANDLERS
// =============================================================================

/**
 * Write config property
 * @param {string} coursePath
 * @param {string} propPath - Dot-notation path (e.g., 'navigation.sidebar.enabled')
 * @param {*} value
 */
async function writeConfig(coursePath, propPath, value) {
    const { original, config } = await loadConfig(coursePath);
    setNestedProperty(config, propPath, value);
    saveConfig(coursePath, original, config);
}

/**
 * Write slide config in structure array
 * @param {string} coursePath
 * @param {string} slideId
 * @param {object} updates - Object with property paths and values, e.g. { 'engagement.required': true }
 */
async function writeSlideConfig(coursePath, slideId, updates) {
    const { original, config } = await loadConfig(coursePath);
    const slide = findStructureItem(config.structure || [], slideId);
    if (!slide) throw new Error(`Slide not found: ${slideId}`);
    
    for (const [propPath, value] of Object.entries(updates)) {
        setNestedProperty(slide, propPath, value);
    }
    saveConfig(coursePath, original, config);
}

/**
 * Write objective property
 * @param {string} coursePath
 * @param {string} objectiveId
 * @param {object} updates - Object with property paths and values
 */
async function writeObjective(coursePath, objectiveId, updates) {
    const { original, config } = await loadConfig(coursePath);
    const objective = config.objectives?.find(o => o.id === objectiveId);
    if (!objective) throw new Error(`Objective not found: ${objectiveId}`);
    
    for (const [propPath, value] of Object.entries(updates)) {
        setNestedProperty(objective, propPath, value);
    }
    saveConfig(coursePath, original, config);
}

/**
 * Write gating conditions for a slide
 * @param {string} coursePath
 * @param {string} slideId
 * @param {object|null} gatingConfig - Full gating object { mode, message, conditions }, or null to remove gating
 */
async function writeGating(coursePath, slideId, gatingConfig) {
    const { original, config } = await loadConfig(coursePath);
    const slide = findStructureItem(config.structure || [], slideId);
    if (!slide) throw new Error(`Slide not found: ${slideId}`);
    
    if (gatingConfig === null) {
        delete slide.navigation?.gating;
    } else {
        if (!slide.navigation) slide.navigation = {};
        slide.navigation.gating = keepFunctions(slide.navigation.gating, gatingConfig);
    }
    saveConfig(coursePath, original, config);
}

/**
 * Rename an objective ID and cascade to all references
 * @param {string} coursePath
 * @param {string} oldId
 * @param {string} newId
 */
async function renameObjective(coursePath, oldId, newId) {
    if (oldId === newId) return;
    
    const { original, config } = await loadConfig(coursePath);
    const objective = config.objectives?.find(o => o.id === oldId);
    if (!objective) throw new Error(`Objective not found: ${oldId}`);
    
    const conflict = config.objectives.find(o => o.id === newId);
    if (conflict) throw new Error(`ID already exists: ${newId}`);
    
    // Rename the objective itself
    objective.id = newId;
    
    // Cascade to all objectiveId references in gating conditions
    function cascadeRename(items) {
        for (const item of items) {
            const conditions = item.navigation?.gating?.conditions;
            if (conditions) {
                for (const cond of conditions) {
                    if (cond.objectiveId === oldId) cond.objectiveId = newId;
                }
            }
            if (item.children) cascadeRename(item.children);
        }
    }
    cascadeRename(config.structure || []);
    
    saveConfig(coursePath, original, config);
}


// =============================================================================
// CONFIG HELPERS
// =============================================================================

async function loadConfig(coursePath) {
    const configFilePath = path.join(coursePath, 'course-config.js');
    // Date.now() alone can collide across queued writes in the same
    // millisecond, causing Node to return a stale ESM module instance.
    const configUrl = pathToFileURL(configFilePath).href + `?v=${Date.now()}-${++_configImportVersion}`;
    const configModule = await import(configUrl);
    const original = configModule.courseConfig || configModule.default;
    return { original, config: cloneConfig(original) };
}

/** Copy the config's objects and arrays; functions and other values are shared */
function cloneConfig(value, ancestors = new Set()) {
    if (value === null || typeof value !== 'object') return value;
    if (!Array.isArray(value) && !isPlainObject(value)) return value;
    if (ancestors.has(value)) throw new Error('courseConfig cannot contain circular references');
    ancestors.add(value);
    const copy = Array.isArray(value)
        ? value.map(item => cloneConfig(item, ancestors))
        : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneConfig(item, ancestors)]));
    ancestors.delete(value);
    return copy;
}

/**
 * Write the changed values into course-config.js. Only the source text of
 * values that differ is touched, so comments, imports, shared constants and
 * formatting in the rest of the file survive.
 */
function saveConfig(coursePath, original, config) {
    const configFilePath = path.join(coursePath, 'course-config.js');
    const source = fs.readFileSync(configFilePath, 'utf-8');
    const configInitializer = findConfigInitializer(parseModule(source));

    if (configInitializer?.type !== 'ObjectExpression') {
        throw new Error('course-config.js must export courseConfig as an object literal for visual editing');
    }

    const functionSources = new Map();
    collectFunctionSources(configInitializer, original, source, functionSources);
    const edits = [];
    diffNode(configInitializer, original, config, { source, edits, functionSources });
    if (edits.length === 0) return;
    fs.writeFileSync(configFilePath, applyEdits(source, edits), 'utf-8');
}

function findConfigInitializer(ast) {
    let defaultExport = null;
    for (const statement of ast?.body || []) {
        if (statement.type === 'ExportDefaultDeclaration') defaultExport = statement.declaration;
        const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
        if (declaration?.type !== 'VariableDeclaration') continue;
        const declarator = declaration.declarations.find(item => item.id?.name === 'courseConfig');
        if (declarator) return declarator.init;
    }
    return defaultExport;
}

function collectFunctionSources(node, value, source, output) {
    if (!node || value === null || value === undefined) return;
    if (typeof value === 'function') {
        output.set(value, source.slice(node.start, node.end));
    } else if (node.type === 'ObjectExpression' && isPlainObject(value)) {
        for (const property of node.properties) {
            const key = propertyName(property);
            if (key === null || property.kind !== 'init') continue;
            if (property.method && typeof value[key] === 'function') {
                // `calculate() {}` has no `function` keyword of its own
                const { start, end, async, generator } = property.value;
                output.set(value[key], `${async ? 'async ' : ''}function${generator ? '*' : ''} ${source.slice(start, end)}`);
            } else {
                collectFunctionSources(property.value, value[key], source, output);
            }
        }
    } else if (node.type === 'ArrayExpression' && Array.isArray(value)) {
        node.elements.forEach((element, index) => collectFunctionSources(element, value[index], source, output));
    }
}

function setNestedProperty(obj, propPath, value) {
    const parts = propPath.split('.');
    const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
    if (parts.some(part => !part || forbidden.has(part))) {
        throw new Error('Invalid configuration property path');
    }
    let current = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        if (current[parts[i]] === null || typeof current[parts[i]] !== 'object') {
            current[parts[i]] = {};
        }
        current = current[parts[i]];
    }
    const name = parts[parts.length - 1];
    current[name] = keepFunctions(current[name], value);
}

/**
 * Values from the preview panels went through JSON, which drops functions
 * (e.g. a custom gating condition's evaluate). Put them back.
 */
function keepFunctions(before, after) {
    if (Array.isArray(before) && Array.isArray(after)) {
        const unchanged = new Map(before.map(item => [JSON.stringify(item), item]));
        return after.map((item, index) => unchanged.get(JSON.stringify(item)) ??
            (before[index]?.type === item?.type ? keepFunctions(before[index], item) : item));
    }
    if (!isPlainObject(before) || !isPlainObject(after)) return after;
    const merged = Object.fromEntries(Object.entries(after).map(([key, item]) => [key, keepFunctions(before[key], item)]));
    for (const [key, item] of Object.entries(before)) {
        if (typeof item === 'function' && !Object.hasOwn(merged, key)) merged[key] = item;
    }
    return merged;
}

function findStructureItem(structure, id) {
    for (const item of structure) {
        if (item.id === id) return item;
        if (item.children) {
            const found = findStructureItem(item.children, id);
            if (found) return found;
        }
    }
    return null;
}

function isPlainObject(value) {
    if (value === null || typeof value !== 'object') return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function isSame(a, b) {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((item, index) => isSame(item, b[index]));
    }
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && isSame(a[key], b[key]));
}

// =============================================================================
// SOURCE EDITING
// Edits are { start, end, text } replacements against one version of the source.
// =============================================================================

/** Collect the edits that turn the literal at `node` from `before` into `after` */
function diffNode(node, before, after, context) {
    if (isSame(before, after)) return;
    const { source, edits, functionSources } = context;

    if (node.type === 'ObjectExpression' && isPlainObject(before) && isPlainObject(after)) {
        const hasDynamicKeys = node.properties.some(property => propertyName(property) === null);
        const properties = new Map(node.properties.map(property => [propertyName(property), property]));
        const removed = Object.keys(before).filter(key => !Object.hasOwn(after, key));
        const added = Object.keys(after).filter(key => !properties.has(key) && !(Object.hasOwn(before, key) && isSame(before[key], after[key])));

        if (!(removed.length && (hasDynamicKeys || added.length))) {
            for (const key of removed) edits.push(removalEdit(source, properties.get(key)));
            for (const [key, property] of properties) {
                if (key === null || !Object.hasOwn(after, key) || isSame(before[key], after[key])) continue;
                if (property.shorthand || property.method || property.kind !== 'init') {
                    const text = `${formatKey(key)}: ${serializeObject(after[key], lineIndent(source, property.start), functionSources)}`;
                    edits.push({ start: property.start, end: property.end, text });
                } else {
                    diffNode(property.value, before[key], after[key], context);
                }
            }
            if (added.length) {
                edits.push(...insertionEdits(source, node, added.map(key => [key, after[key]]), functionSources));
            }
            return;
        }
    }

    if (node.type === 'ArrayExpression' && Array.isArray(before) && Array.isArray(after) &&
        node.elements.length === before.length && node.elements.every(element => element && element.type !== 'SpreadElement')) {
        if (before.length === after.length) {
            node.elements.forEach((element, index) => diffNode(element, before[index], after[index], context));
            return;
        }
        if (before.length > 0 && after.length > before.length && before.every((item, index) => isSame(item, after[index]))) {
            edits.push(...insertionEdits(source, node, after.slice(before.length).map(item => [null, item]), functionSources));
            return;
        }
        const firstChange = before.findIndex((item, index) => !isSame(item, after[index]));
        if (after.length === before.length - 1 && isSame(before.toSpliced(firstChange, 1), after)) {
            edits.push(removalEdit(source, node.elements[firstChange]));
            return;
        }
    }

    edits.push(replacementEdit(source, node, after, functionSources));
}

/**
 * Apply edits and check that the result is still valid JavaScript
 * @param {string} source
 * @param {Array<{start: number, end: number, text: string}>} edits
 * @returns {string}
 */
export function applyEdits(source, edits) {
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    let result = '';
    let position = 0;
    for (const { start, end, text } of edits.toSorted((a, b) => a.start - b.start)) {
        result += source.slice(position, start) + text.replace(/\r?\n/g, eol);
        position = end;
    }
    result += source.slice(position);
    if (!parseModule(result)) throw new Error('Edit was not saved: it would leave the file with a syntax error');
    return result;
}

/** Replace a value, keeping the quote style of a string */
export function replacementEdit(source, node, value, functionSources) {
    const quote = source[node.start];
    const text = typeof value === 'string' && ['\'', '"', '`'].includes(quote)
        ? quoteString(value, quote)
        : serializeObject(value, lineIndent(source, node.start), functionSources);
    return { start: node.start, end: node.end, text };
}

/** Remove a property or array item with its comma, and its line when nothing else is on it */
export function removalEdit(source, node) {
    let start = node.start;
    let end = node.end + source.slice(node.end).match(/^\s*,|/)[0].length;
    const lineStart = source.lastIndexOf('\n', start - 1) + 1;
    const restOfLine = source.slice(end).match(/^[ \t]*(?:\/\/[^\n]*)?\r?\n/);
    if (!source.slice(lineStart, start).trim() && restOfLine) {
        start = lineStart;
        end += restOfLine[0].length;
    }
    return { start, end, text: '' };
}

/**
 * Add entries at the end of an object or array literal
 * @param {string} source
 * @param {object} node - ObjectExpression or ArrayExpression
 * @param {Array<[string|null, *]>} entries - [key, value] pairs (null keys for arrays)
 */
export function insertionEdits(source, node, entries, functionSources) {
    const members = node.properties || node.elements;
    const last = members.at(-1);
    const isMultiline = source.slice(node.start, node.end).includes('\n');
    const indent = last && isMultiline
        ? lineIndent(source, last.start)
        : lineIndent(source, node.start) + INDENT;
    const texts = entries.map(([key, value]) => (key === null ? '' : `${formatKey(key)}: `) +
        serializeObject(value, indent, functionSources));

    if (!last) {
        // Keep any comment inside the empty literal
        const inside = source.slice(node.start + 1, node.end - 1).trimEnd();
        const start = node.start + 1 + inside.length;
        const text = texts.map(item => `\n${indent}${item}`).join(',') + `\n${lineIndent(source, node.start)}`;
        return [{ start, end: node.end - 1, text }];
    }

    const comma = source.slice(last.end).match(/^\s*,|/)[0];
    const afterLast = last.end + comma.length;
    if (!isMultiline) {
        return [{ start: afterLast, end: afterLast, text: `${comma ? '' : ','} ${texts.join(', ')}` }];
    }
    // A comment after the last entry stays on that entry's line
    const position = afterLast + source.slice(afterLast).match(/^(?:[ \t]*\/\/[^\r\n]*)?/)[0].length;
    const inserted = texts.map(item => `\n${indent}${item}`).join(',');
    if (comma || position === afterLast) {
        return [{ start: position, end: position, text: `${comma ? '' : ','}${inserted}${comma ? ',' : ''}` }];
    }
    return [{ start: last.end, end: last.end, text: ',' }, { start: position, end: position, text: inserted }];
}

const INDENT = '    ';

function lineIndent(source, position) {
    return source.slice(source.lastIndexOf('\n', position - 1) + 1).match(/^[ \t]*/)[0];
}

function formatKey(key) {
    return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key) ? key : quoteString(key, '\'');
}

/** Write a string as a JS literal delimited by `quote` (', " or `) */
export function quoteString(value, quote) {
    const escaped = value
        .replace(/\\/g, '\\\\')
        .replaceAll(quote, `\\${quote}`)
        .replace(/\r/g, '\\r')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
    return quote + (quote === '`' ? escaped.replace(/\$\{/g, '\\${') : escaped.replace(/\n/g, '\\n')) + quote;
}

function serializeObject(obj, indent = '', functionSources = new Map(), ancestors = new WeakSet()) {
    const innerIndent = indent + INDENT;

    if (obj === null) return 'null';
    if (obj === undefined) return 'undefined';
    if (typeof obj === 'boolean') return String(obj);
    if (typeof obj === 'number') {
        if (!Number.isFinite(obj)) throw new Error('courseConfig cannot contain NaN or Infinity');
        return String(obj);
    }
    if (typeof obj === 'string') return quoteString(obj, '\'');
    if (typeof obj === 'function') return functionSources.get(obj) || obj.toString();
    if (typeof obj !== 'object') throw new Error(`Unsupported courseConfig value type: ${typeof obj}`);

    if (ancestors.has(obj)) throw new Error('courseConfig cannot contain circular references');
    ancestors.add(obj);

    let result;
    if (Array.isArray(obj)) {
        const items = obj.map(item => innerIndent + serializeObject(item, innerIndent, functionSources, ancestors));
        result = items.length ? `[\n${items.join(',\n')}\n${indent}]` : '[]';
        if (obj.length && obj.every(item => item === null || typeof item !== 'object')) {
            const inline = `[${items.map(item => item.trim()).join(', ')}]`;
            if (inline.length <= 100 && !inline.includes('\n')) result = inline;
        }
    } else {
        if (!isPlainObject(obj)) {
            throw new Error(`Unsupported courseConfig object type: ${obj.constructor?.name || 'unknown'}`);
        }
        const props = Object.entries(obj).map(([key, val]) =>
            `${innerIndent}${formatKey(key)}: ${serializeObject(val, innerIndent, functionSources, ancestors)}`);
        result = props.length ? `{\n${props.join(',\n')}\n${indent}}` : '{}';
    }
    ancestors.delete(obj);
    return result;
}
