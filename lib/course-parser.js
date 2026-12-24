/**
 * Course Parser - Unified parsing utility for CourseCode
 * 
 * Provides a single source of truth for course data:
 * - Universal element parsing (all HTML elements with paths + offsets)
 * - Schema-driven interaction extraction
 * - Narration extraction
 * - Course config inclusion
 * 
 * Consumers: preview-server, export-content, vite-plugin, linter
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { parse } from 'acorn';
import { UNKNOWN_VALUE } from './validation-rules.js';

// =============================================================================
// PUBLIC API
// =============================================================================

/**
 * Parse an entire course
 * @param {string} coursePath - Path to course directory
 * @returns {Promise<CourseData>}
 */
export async function parseCourse(coursePath) {
    // Load config (direct import, no parsing needed)
    const configPath = path.join(coursePath, 'course-config.js');
    const configUrl = pathToFileURL(configPath).href + `?t=${Date.now()}`;
    const configModule = await import(configUrl);
    const config = configModule.courseConfig || configModule.default;



    // Parse all slides
    const slidesDir = path.join(coursePath, 'slides');
    const files = fs.existsSync(slidesDir)
        ? fs.readdirSync(slidesDir, { recursive: true }).map(f => f.replaceAll(path.sep, '/')).filter(f => f.endsWith('.js'))
        : [];

    const slides = {};
    const assessments = [];

    for (const file of files) {
        const filePath = path.join(slidesDir, file);
        const slideId = file.slice(0, -'.js'.length);
        const source = fs.readFileSync(filePath, 'utf-8');

        // Check if it's an assessment
        const assessment = extractAssessment(source, slideId);
        if (assessment) {
            assessments.push(assessment);
            continue;
        }

        // Parse as regular slide
        slides[slideId] = {
            file,
            ...parseSlideSource(source, slideId)
        };
    }

    return {
        config,
        slides,
        assessments
    };
}

/**
 * Parse a single slide source (for on-demand editing)
 * @param {string} source - JavaScript source code
 * @param {string} slideId - Slide ID
 * @param {object} schemas - Interaction schemas
 * @returns {SlideData}
 */
export function parseSlideSource(source, slideId) {
    // Step 1: Extract template literals
    const templates = findTemplateAssignments(source);
    const html = templates.map(t => t.content).join('\n');

    // Step 2: Parse ALL elements universally
    const elements = parseElements(html, templates);

    // Step 3: Extract interactions (id and type only - schemas loaded at runtime)
    const interactions = extractInteractions(source, slideId);

    // Step 4: Extract narration
    const narration = extractNarration(source);

    // Step 5: Compute header convenience accessor
    const header = computeHeader(elements);

    return {
        templateHtml: templates.map(t => t.content),
        elements,
        interactions,
        narration,
        header
    };
}

/**
 * Resolve an element by its structural path
 * @param {Element[]} elements - Parsed elements array
 * @param {string} targetPath - Path like "header.0/h1.0"
 * @returns {Element|null}
 */
export function resolveElementByPath(elements, targetPath) {
    return elements.find(el => el.path === targetPath) || null;
}


// =============================================================================
// UNIVERSAL ELEMENT PARSER
// =============================================================================

/**
 * Semantic detection table - maps class/tag/attribute patterns to semantic types
 */
const SEMANTIC_PATTERNS = [
    { match: (el) => el.tag === 'h1' && el.parentPath?.includes('slide-header'), semantic: 'title' },
    { match: (el) => el.tag === 'p' && el.parentPath?.includes('slide-header'), semantic: 'description' },
    { match: (el) => el.className?.includes('callout'), semantic: 'callout' },
    { match: (el) => el.className?.includes('card') && !el.className?.includes('flip-card'), semantic: 'card' },
    { match: (el) => el.attributes?.['data-component'], semanticFn: (el) => el.attributes['data-component'] },
    { match: (el) => el.tag === 'table', semantic: 'table' },
    { match: (el) => el.className?.includes('pattern-intro-cards'), semantic: 'intro-cards' },
    { match: (el) => el.className?.includes('pattern-steps'), semantic: 'steps' },
    { match: (el) => el.className?.includes('pattern-features'), semantic: 'features' },
    { match: (el) => el.className?.includes('pattern-comparison'), semantic: 'comparison' },
    { match: (el) => el.className?.includes('pattern-stats'), semantic: 'stats' },
    { match: (el) => el.className?.includes('pattern-content-image'), semantic: 'content-image' },
    { match: (el) => el.className?.includes('pattern-hero'), semantic: 'hero' },
    { match: (el) => el.className?.includes('pattern-timeline'), semantic: 'timeline' },
    { match: (el) => el.className?.includes('pattern-quote'), semantic: 'quote' },
    { match: (el) => el.className?.includes('pattern-checklist'), semantic: 'checklist' },
    { match: (el) => el.tag === 'h2', semantic: 'heading' },
    { match: (el) => el.tag === 'h3', semantic: 'subheading' },
    { match: (el) => el.tag === 'p' && !el.parentPath?.includes('slide-header'), semantic: 'paragraph' },
    { match: (el) => el.tag === 'li', semantic: 'list-item' },
];

/**
 * Parse ALL HTML elements into a flat array with paths and offsets
 * @param {string} html - HTML content
 * @param {Array} templates - Template info with line offsets
 * @returns {Element[]}
 */
export function parseElements(html) {
    const elements = [];
    const stack = [];
    const siblingCounters = [{}];

    // Self-closing tags
    const selfClosingTags = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'area', 'base', 'col', 'embed', 'source', 'track', 'wbr']);

    const tags = scanTags(html);
    for (const { start, end, isClosing, tag, attrString, attrMask } of tags) {
        if (isClosing) {
            // Finalize the element this tag closes. A stray closing tag closes nothing.
            const openIndex = stack.findLastIndex(el => el.tag === tag);
            if (openIndex === -1) continue;
            for (const el of stack.splice(openIndex)) {
                el.innerEnd = start;
                el.endOffset = el.tag === tag ? end : start;
                if (el.tag !== tag) el.unclosed = true;
                siblingCounters.pop();
            }
        } else {
            // Opening tag - parse attributes and push to stack
            const attributes = parseAttributes(attrString, attrMask);
            const className = typeof attributes.class === 'string' ? attributes.class : '';

            // Calculate sibling index for path
            const counters = siblingCounters[siblingCounters.length - 1];
            const pathKey = className.split(' ')[0] || tag;
            counters[pathKey] = counters[pathKey] || 0;
            const siblingIndex = counters[pathKey]++;

            // Build path
            const parentPath = stack.length > 0 ? stack[stack.length - 1].path : '';
            const segment = `${pathKey}.${siblingIndex}`;
            const elementPath = parentPath ? `${parentPath}/${segment}` : segment;

            const element = {
                path: elementPath,
                parentPath,
                tag,
                className,
                attributes,
                startOffset: start,
                innerStart: end,
                innerEnd: null,
                endOffset: null,
                innerText: null,
                semantic: null
            };

            if (selfClosingTags.has(tag) || /(?:^|[\s"'\u0001])\/$/.test(attrMask)) {
                element.innerEnd = element.innerStart;
                element.endOffset = element.innerStart;
            } else {
                stack.push(element);
                siblingCounters.push({});
            }

            elements.push(element);
        }
    }

    // Extract inner text and detect semantics for finalized elements
    const text = blankMarkup(html, tags);
    for (const el of elements) {
        if (el.innerEnd !== null) {
            el.innerText = text.slice(el.innerStart, el.innerEnd).replaceAll('\0', '').replace(/\s+/g, ' ').trim();
            el.semantic = detectSemantic(el);
            if (el.tag === 'pre') el.rawText = text.slice(el.innerStart, el.innerEnd).replaceAll('\0', '').replace(/^\n|\s+$/g, '');
        }
        el.children = []; // Initialize children array
    }

    // Build parent-child relationships
    const elementsByPath = new Map(elements.map(el => [el.path, el]));
    for (const el of elements) {
        if (el.parentPath) {
            const parent = elementsByPath.get(el.parentPath);
            if (parent) {
                parent.children.push(el);
            }
        }
    }

    return elements;
}

// =============================================================================
// READABLE CONTENT (export and Review panel)
// =============================================================================

const BLOCK_TAGS = new Set([
    'address', 'article', 'aside', 'blockquote', 'dd', 'details', 'div', 'dl', 'dt', 'fieldset',
    'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'li', 'main', 'nav',
    'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul'
]);
const SKIPPED_TAGS = new Set(['button', 'script', 'style', 'svg', 'select', 'textarea', 'template']);
const ITEM_CLASSES = {
    'intro-cards': /(?:^|\s)(?:intro-)?card(?:\s|$)/,
    features: /(?:^|\s)feature(?:-item|-card)?(?:\s|$)/,
    steps: /(?:^|\s)step(?:-item)?(?:\s|$)/,
    timeline: /(?:^|\s)timeline-(?:item|event)(?:\s|$)/,
    'interactive-timeline': /(?:^|\s)timeline-(?:item|event)(?:\s|$)/,
    comparison: /(?:^|\s)comparison-(?:item|column)(?:\s|$)/,
    stats: /(?:^|\s)stat(?:-item|-card)?(?:\s|$)/,
    checklist: /(?:^|\s)checklist-item(?:\s|$)/
};

const isBlock = el => BLOCK_TAGS.has(el.tag) || SKIPPED_TAGS.has(el.tag);
const hasClass = (el, pattern) => pattern.test(el.className || '');

function descendants(el) {
    return el.children.flatMap(child => [child, ...descendants(child)]);
}

/** Text that belongs to a block itself rather than to the blocks nested in it */
function ownText(el, blocks) {
    return blocks.reduce((text, block) => text.replace(block.innerText || '', () => ' '), el.innerText || '')
        .replace(/\s+/g, ' ').trim();
}

/** Outermost descendants that satisfy a condition */
function outermost(el, accept) {
    return el.children.flatMap(child => accept(child) ? [child] : outermost(child, accept));
}

/**
 * Describe parsed elements as an ordered list of readable content blocks:
 * heading {level, text}, paragraph {text}, code {text}, list {ordered, items: [{text, blocks}]},
 * table {rows: [[{text, header}]]}, quote {text}, callout {blocks}, panels {items: [{title, blocks}]},
 * items {pattern, items: [{label, title, blocks}]}
 * The slide header's title and description are left out: parseSlideSource returns them as `header`.
 * @param {Element[]} elements - Elements from parseElements
 * @returns {object[]}
 */
export function describeContent(elements) {
    const header = [elements.find(el => el.semantic === 'title'), elements.find(el => el.semantic === 'description')];
    const root = { tag: 'body', children: elements.filter(el => !el.parentPath), innerText: '' };
    return describeChildren(withoutElements(root, el => header.includes(el)));
}

function describeBlock(el) {
    if (SKIPPED_TAGS.has(el.tag) || !el.innerText) return [];

    if (el.tag === 'pre') return [{ type: 'code', text: el.rawText }];
    if (el.tag === 'table') return describeTable(el);
    if (el.tag === 'ul' || el.tag === 'ol') return describeList(el);
    if (/^h[1-6]$/.test(el.tag)) return [{ type: 'heading', level: Number(el.tag[1]), text: el.innerText }];

    const component = el.attributes['data-component'] || el.semantic;
    if (component === 'tabs') return describeTabs(el);
    if (component === 'accordion') return describeAccordion(el);
    if (component === 'quote') {
        const isPart = child => hasClass(child, /(?:^|\s)quote-(?:text|author|role)(?:\s|$)/) ||
            (BLOCK_TAGS.has(child.tag) && !descendants(child).some(nested => isPart(nested)));
        return [{ type: 'quote', text: outermost(el, isPart).map(part => part.innerText).filter(Boolean).join(' — ') || el.innerText }];
    }
    if (Object.hasOwn(ITEM_CLASSES, component)) {
        const described = describeItems(el, component);
        if (described) return described;
    }

    const blocks = describeChildren(el);
    return hasClass(el, /(?:^|\s)callout(?:\s|$)/) || el.attributes['data-component'] === 'callout' ? [{ type: 'callout', blocks }] : blocks;
}

function describeChildren(el) {
    const blocks = outermost(el, isBlock);
    const text = ownText(el, blocks);
    return [...(text ? [{ type: 'paragraph', text }] : []), ...blocks.flatMap(describeBlock)];
}

function describeList(el) {
    const items = el.children.filter(child => child.tag === 'li' && child.innerText).map(item => {
        const blocks = describeChildren(item);
        const text = blocks[0]?.type === 'paragraph' ? blocks.shift().text : '';
        return { text, blocks };
    });
    return items.length ? [{ type: 'list', ordered: el.tag === 'ol', items }] : [];
}

function describeTable(el) {
    const rows = outermost(el, child => child.tag === 'tr')
        .map(row => row.children.filter(cell => cell.tag === 'td' || cell.tag === 'th')
            .map(cell => ({ text: cell.innerText || '', header: cell.tag === 'th' })))
        .filter(cells => cells.length > 0);
    const caption = el.children.find(child => child.tag === 'caption' && child.innerText);
    return [
        ...(caption ? [{ type: 'paragraph', text: caption.innerText }] : []),
        ...(rows.length ? [{ type: 'table', rows }] : [])
    ];
}

function describeTabs(el) {
    const all = descendants(el);
    const buttons = all.filter(child => child.tag === 'button' && child.attributes['data-tab']);
    const panels = [];
    const items = buttons.map(button => {
        const ids = [button.attributes['aria-controls'], button.attributes['data-tab']].filter(Boolean);
        const panel = all.find(child => child !== button && ids.includes(child.attributes.id));
        if (panel) panels.push(panel);
        return { title: button.innerText || button.attributes['data-tab'], blocks: panel ? describeChildren(panel) : [] };
    });
    if (!items.some(item => item.blocks.length)) return describeChildren(el);
    const surrounding = describeChildren(withoutElements(el, child => panels.includes(child)));
    return [...surrounding, { type: 'panels', items }];
}

function describeAccordion(el) {
    const panels = outermost(el, child => typeof child.attributes['data-title'] === 'string' || hasClass(child, /(?:^|\s)accordion-item(?:\s|$)/));
    if (!panels.length) return describeChildren(el);
    return [...describeChildren(withoutElements(el, child => panels.includes(child))), {
        type: 'panels',
        items: panels.map(panel => ({
            title: panel.attributes['data-title'] || outermost(panel, child => child.tag === 'button')[0]?.innerText || 'Untitled',
            blocks: describeChildren(panel)
        }))
    }];
}

function describeItems(el, component) {
    // Decorations are generated from position or are icons, so they carry no content
    const decorative = /(?:^|\s)(?:step-number|feature-icon|timeline-marker|timeline-event-marker)(?:\s|$)/;
    const isItem = child => hasClass(child, ITEM_CLASSES[component]) || (component !== 'comparison' && child.tag === 'li');
    const found = outermost(el, isItem);
    if (!found.length) return null;

    const items = found.map(item => {
        const labelEl = descendants(item).find(child => hasClass(child, /(?:^|\s)(?:timeline-date|timeline-event-label|stat-value)(?:\s|$)/));
        const label = labelEl?.innerText || item.attributes['data-date'] || item.attributes['data-year'] || '';
        const blocks = describeChildren(withoutElements(item, child => child === labelEl || hasClass(child, decorative)));
        const titleIndex = blocks.findIndex(block => block.type === 'heading');
        const title = titleIndex === 0 ? blocks.shift().text : '';
        return { label, title, blocks, checked: hasClass(item, /(?:^|\s)completed(?:\s|$)/) };
    }).filter(item => item.label || item.title || item.blocks.length);

    const surrounding = describeChildren(withoutElements(el, isItem));
    return [...surrounding, ...(items.length ? [{ type: 'items', pattern: component, items }] : [])];
}

/** Copy of an element without the descendants that match */
function withoutElements(el, matches) {
    let innerText = el.innerText || '';
    const children = [];
    for (const child of el.children) {
        const kept = matches(child) ? { innerText: '' } : withoutElements(child, matches);
        if (kept.children) children.push(kept);
        if (child.innerText && kept.innerText !== child.innerText) {
            innerText = innerText.replace(child.innerText, () => kept.innerText);
        }
    }
    return { ...el, children, innerText: innerText.trim() };
}

/**
 * List the tags in HTML or in the raw source of an HTML template literal.
 * Markup inside strings nested in ${...} counts; JavaScript code, HTML comments
 * and `>` inside quoted or interpolated attribute values do not.
 *
 * attrMask is attrString with each ${...} replaced by \u0001 characters, so its
 * quotes and spaces can't be mistaken for attribute syntax.
 * @param {string} html
 * @returns {Array<{start: number, end: number, isClosing: boolean, tag: string, attrString: string, attrMask: string}>}
 */
function scanTags(html) {
    const tags = [];

    // Scans markup until an unescaped `stop` (or the end); returns its index.
    function scanMarkup(from, stop) {
        let tagStart = -1;
        let mask = '';
        let quote = null;
        let previous = '';
        let i = from;

        while (i < html.length) {
            const char = html[i];
            if (char === '\\') {
                if (tagStart !== -1) mask += html.slice(i, i + 2);
                i += 2;
                continue;
            }
            if (char === stop) return i;
            if (char === '$' && html[i + 1] === '{' && stop !== '"' && stop !== '\'') {
                const literals = [];
                const close = scanCode(html, i + 2, tagStart === -1 ? literals : null);
                const next = close === -1 ? html.length : close + 1;
                if (tagStart !== -1) {
                    mask += '\u0001'.repeat(next - i);
                    previous = '\u0001';
                }
                for (const literal of literals) scanMarkup(literal.start + 1, html[literal.start]);
                i = next;
                continue;
            }
            if (tagStart === -1) {
                if (html.startsWith('<!--', i)) {
                    const close = html.indexOf('-->', i + 4);
                    i = close === -1 ? html.length : close + 3;
                    continue;
                }
                if (char === '<' && /^<\/?[a-zA-Z]/.test(html.slice(i, i + 3))) {
                    tagStart = i;
                    mask = '';
                    quote = null;
                    previous = '';
                }
            } else if (quote) {
                if (char === quote) quote = null;
            } else if (char === '>') {
                pushTag(tagStart, i + 1, mask);
                tagStart = -1;
                i++;
                continue;
            } else if ((char === '"' || char === '\'') && previous === '=') {
                quote = char;
            }
            if (tagStart !== -1) {
                mask += char;
                if (!/\s/.test(char)) previous = char;
            }
            i++;
        }
        return i;
    }

    function pushTag(start, end, mask) {
        const name = mask.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/);
        const attrMask = mask.slice(name[0].length);
        tags.push({
            start,
            end,
            isClosing: name[1] === '/',
            tag: name[2].toLowerCase(),
            attrString: html.slice(start + name[0].length, end - 1),
            attrMask
        });
    }

    scanMarkup(0, null);
    return tags;
}

/** Replace tags and comments with NUL characters, keeping every offset */
function blankMarkup(html, tags) {
    let result = '';
    let position = 0;
    for (const { start, end, tag } of tags) {
        // A line break separates words
        result += html.slice(position, start) + (tag === 'br' ? ' ' : '\0').padEnd(end - start, '\0');
        position = end;
    }
    result += html.slice(position);
    return result.replace(/<!--[\s\S]*?-->/g, comment => '\0'.repeat(comment.length));
}

/**
 * Locate HTML attributes in a tag's attribute text
 * @param {string} attrMask - Attribute text with ${...} masked (see scanTags)
 * @returns {Array<{name: string, start: number, end: number, valueStart: number, valueEnd: number}>}
 *   Offsets into the attribute text; valueStart is -1 for a bare attribute
 */
export function locateAttributes(attrMask) {
    const attrRegex = /([a-zA-Z][a-zA-Z0-9-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/dg;
    return [...attrMask.matchAll(attrRegex)].map(match => {
        const value = match.indices[2] ?? match.indices[3] ?? match.indices[4] ?? [-1, -1];
        return {
            name: match[1],
            start: match.indices[0][0],
            end: match.indices[0][1],
            valueStart: value[0],
            valueEnd: value[1]
        };
    });
}

/**
 * Parse HTML attributes from attribute string
 * @param {string} attrString - Attribute portion of tag
 * @param {string} attrMask - The same text with ${...} masked
 * @returns {object}
 */
function parseAttributes(attrString, attrMask) {
    const attrs = {};
    for (const { name, valueStart, valueEnd } of locateAttributes(attrMask)) {
        attrs[name] = valueStart === -1 ? true : attrString.slice(valueStart, valueEnd);
    }
    return attrs;
}

/**
 * Split the opening tag at the start of `source` into its parts
 * @param {string} source - Template source starting at '<'
 * @returns {{end: number, tag: string, attrString: string, attrMask: string}|null}
 */
export function parseOpeningTag(source) {
    const tag = scanTags(source).find(item => item.start === 0);
    return tag && !tag.isClosing ? tag : null;
}

/**
 * Detect semantic type for an element
 * @param {Element} el - Element to check
 * @returns {string|null}
 */
function detectSemantic(el) {
    for (const pattern of SEMANTIC_PATTERNS) {
        if (pattern.match(el)) {
            return pattern.semanticFn ? pattern.semanticFn(el) : pattern.semantic;
        }
    }
    return null;
}

/**
 * Compute header from elements (convenience accessor)
 * @param {Element[]} elements
 * @returns {{ title?: string, description?: string }}
 */
function computeHeader(elements) {
    const title = elements.find(el => el.semantic === 'title');
    const description = elements.find(el => el.semantic === 'description');

    return {
        title: title?.innerText || null,
        description: description?.innerText || null
    };
}

// =============================================================================
// TEMPLATE EXTRACTION (JS → HTML)
// =============================================================================

/**
 * Find template literal assignments (.innerHTML = `...`)
 * @param {string} source - JavaScript source code
 * @returns {Array<{start: number, end: number, content: string, lineOffset: number}>}
 */
export function findTemplateAssignments(source) {
    return locateTemplates(source).map(({ start, end }) => ({
        start: start - 1,
        end: end + 1,
        content: cleanTemplateString(source.slice(start, end)),
        lineOffset: source.substring(0, start - 1).split('\n').length
    })).filter(template => template.content);
}

/**
 * Locate the body of every `.innerHTML = \`...\`` template literal
 * @param {string} source - JavaScript source code
 * @returns {Array<{start: number, end: number}>} Offsets between the backticks
 */
export function locateTemplates(source) {
    const templates = [];
    const ast = parseModule(source);

    if (ast) {
        walkNodes(ast, node => {
            if (node.type === 'AssignmentExpression' && node.operator === '=' &&
                node.right.type === 'TemplateLiteral' &&
                node.left.type === 'MemberExpression' && node.left.property.name === 'innerHTML') {
                templates.push({ start: node.right.start + 1, end: node.right.end - 1 });
            }
        });
        return templates.sort((a, b) => a.start - b.start);
    }

    const pattern = /\.innerHTML\s*=\s*`/g;
    let match;
    while ((match = pattern.exec(source)) !== null) {
        const start = match.index + match[0].length;
        const end = findTemplateEnd(source, start);
        if (end !== -1) templates.push({ start, end });
    }
    return templates;
}

/**
 * Short fingerprint of every template in a file. The preview page carries it, so
 * an edit made on a page that no longer matches the source can be refused.
 * @param {string} source - JavaScript source code
 * @returns {string}
 */
export function getTemplatesVersion(source) {
    const hash = crypto.createHash('sha256');
    for (const { start, end } of locateTemplates(source)) hash.update(source.slice(start, end)).update('\0');
    return hash.digest('hex').slice(0, 12);
}

/**
 * Clean template string - remove ${...} expressions and resolve escapes
 * @param {string} template
 * @returns {string}
 */
function cleanTemplateString(template) {
    let result = '';
    let i = 0;

    while (i < template.length) {
        if (template[i] === '$' && template[i + 1] === '{') {
            const close = scanCode(template, i + 2);
            i = close === -1 ? template.length : close + 1;
        } else if (template[i] === '\\') {
            const escape = template.slice(i).match(/^\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/);
            result += escape ? resolveEscape(escape[0]) : '';
            i += escape ? escape[0].length : 1;
        } else {
            result += template[i];
            i++;
        }
    }

    // Line breaks inside <pre> are part of the content
    return result.replace(/(<pre\b[\s\S]*?<\/pre>)|\s+/gi, (_match, pre) => pre ?? ' ').trim();
}

function resolveEscape(escape) {
    const code = escape.match(/^\\[ux]\{?([0-9a-fA-F]+)\}?$/);
    if (code) return String.fromCodePoint(Math.min(parseInt(code[1], 16), 0x10ffff));
    const char = escape[1];
    if (char === 'n') return '\n';
    if ('rtvf'.includes(char)) return ' ';
    return char === '\n' || char === '\r' ? '' : char;
}

// =============================================================================
// INTERACTION EXTRACTION
// =============================================================================

// Use AST-based extractor to avoid importing runtime dependencies during build
import { getRegisteredTypes, getFullSchema, getFactoryName } from './schema-extractor.js';
import { VOICE_SETTING_KEYS } from '../framework/scripts/narration-parser.js';

/**
 * Extract interaction configs from slide source
 * Extracts id, type, AND full schema from the catalog
 * @param {string} content - Source code
 * @param {string} slideId - Slide ID
 * @returns {Array}
 */
export function extractInteractions(content, slideId) {
    const ast = parseModule(content);
    if (!ast) return [];

    const factoryTypes = new Map();
    const types = getRegisteredTypes();
    for (const type of types) {
        const factoryName = getFactoryName(type);
        if (factoryName) factoryTypes.set(factoryName, type);
    }

    const evaluate = createEvaluator(ast, content);
    const interactions = [];
    walkNodes(ast, node => {
        if (node.type !== 'CallExpression' || !node.arguments.length) return;
        const type = factoryTypes.get(node.callee.name ?? node.callee.property?.name);
        if (!type) return;

        const config = evaluate(node.arguments[0]);
        if (!isPlainObject(config) || typeof config.id !== 'string' || !config.id) return;
        interactions.push({ ...config, type, slideId, schema: getFullSchema(type) });
    });

    return interactions.sort((a, b) => types.indexOf(a.type) - types.indexOf(b.type));
}

// =============================================================================
// NARRATION EXTRACTION
// =============================================================================

/**
 * Extract narration from source
 * @param {string} source
 * @returns {Object|null}
 */
export function extractNarration(source) {
    const ast = parseModule(source);
    const node = ast && findExportedConst(ast, 'narration');
    if (!node) return null;

    const narration = createEvaluator(ast, source)(node);
    if (typeof narration === 'string') return { slide: narration.trim() };
    if (!isPlainObject(narration)) return null;

    const texts = Object.entries(narration)
        .filter(([key, value]) => typeof value === 'string' && !VOICE_SETTING_KEYS.includes(key))
        .map(([key, value]) => [key, value.trim()]);
    return texts.length > 0 ? Object.fromEntries(texts) : null;
}

// =============================================================================
// ASSESSMENT EXTRACTION
// =============================================================================

/**
 * Check if file is an assessment and extract config
 * @param {string} source
 * @param {string} slideId
 * @returns {object|null}
 */
export function extractAssessment(source, slideId) {
    if (!source.includes('assessmentId:')) return null;

    const ast = parseModule(source);
    const configNode = ast && findExportedConst(ast, 'config');
    if (!configNode) return null;

    const evaluate = createEvaluator(ast, source);
    const config = evaluate(configNode);
    if (!isPlainObject(config) || typeof config.id !== 'string' || !config.id) return null;

    // Slides that build their config at runtime usually keep the list in a constant
    const listNamed = name => {
        const list = Array.isArray(config[name]) ? config[name] : evaluate.byName(name);
        return Array.isArray(list) ? list.filter(isPlainObject) : [];
    };

    return {
        id: config.id,
        slideId,
        title: typeof config.title === 'string' && config.title ? config.title : config.id,
        settings: readSettings(config, createEvaluator(ast, source, { keepUnknown: true })(configNode)),
        questions: describeQuestions(listNamed('questions'), slideId),
        questionBanks: listNamed('questionBanks').filter(bank => bank.id).map(bank => {
            const questions = describeQuestions(Array.isArray(bank.questions) ? bank.questions.filter(isPlainObject) : [], slideId);
            return { id: bank.id, selectCount: bank.selectCount || questions.length, questions };
        })
    };
}

/**
 * Assessment settings that can be read without running code. When code sets the
 * passing score, `passingScore` is present but undefined, which is not the same
 * as leaving it out: that means the framework default.
 */
function readSettings(config, configWithUnknowns) {
    const settings = isPlainObject(config.settings) ? config.settings : {};
    const { settings: written } = configWithUnknowns;
    const isComputed = written === UNKNOWN_VALUE || written?.passingScore === UNKNOWN_VALUE ||
        ((written ?? configWithUnknowns)[UNKNOWN_VALUE] && settings.passingScore === undefined);
    return isComputed ? { ...settings, passingScore: undefined } : settings;
}

/**
 * Read the questions an assessment slide passes to the framework, for linting.
 * Unlike extractAssessment, nothing is left out: a value that only exists at
 * runtime is UNKNOWN_VALUE, and an object that may have further properties
 * carries `[UNKNOWN_VALUE]: true`.
 * @param {string} source
 * @returns {{questions: *, questionBanks: *}|null} null when the slide has no readable config
 */
export function readAssessmentQuestions(source) {
    const ast = parseModule(source);
    const configNode = ast && findExportedConst(ast, 'config');
    if (!configNode) return null;
    const evaluate = createEvaluator(ast, source, { keepUnknown: true });

    // Slides usually merge the exported config with the questions they define in render()
    const candidates = [];
    walkNodes(ast, node => {
        const name = node.type === 'CallExpression' && (node.callee.name ?? node.callee.property?.name);
        if (name === 'createAssessment' && node.arguments.length) candidates.push(evaluate(node.arguments[0]));
    });
    candidates.push(evaluate(configNode));

    const config = candidates.find(item => isPlainObject(item) && (item.questions !== undefined || item.questionBanks !== undefined));
    return config ? { questions: config.questions, questionBanks: config.questionBanks } : null;
}

/** Attach slide and schema information to assessment questions */
function describeQuestions(questions, slideId) {
    return questions.filter(question => question.id && question.type).map(question => {
        const { type } = question;
        const normalizedType = type === 'multiple-choice-single' || type === 'multiple-choice-multiple'
            ? 'multiple-choice'
            : type;
        return { ...question, slideId, schema: getFullSchema(type) || getFullSchema(normalizedType) };
    });
}

// =============================================================================
// STATIC EVALUATION
// =============================================================================

/**
 * Parse module source, or return null when it has a syntax error
 * @param {string} source
 * @returns {object|null} ESTree Program
 */
export function parseModule(source) {
    try {
        return parse(source, {
            ecmaVersion: 'latest',
            sourceType: 'module',
            allowHashBang: true,
            allowReturnOutsideFunction: true
        });
    } catch {
        return null;
    }
}

/** Visit every node of an ESTree tree in source order */
export function walkNodes(node, visit) {
    visit(node);
    for (const key of Object.keys(node)) {
        const child = node[key];
        for (const item of Array.isArray(child) ? child : [child]) {
            if (item && typeof item.type === 'string') walkNodes(item, visit);
        }
    }
}

/** Name of a non-computed object property, or null */
export function propertyName(property) {
    if (property.type !== 'Property' || property.computed) return null;
    return property.key.type === 'Identifier' ? property.key.name : String(property.key.value);
}

/** Initializer of `export const <name>`, or null */
export function findExportedConst(ast, name) {
    for (const statement of ast.body) {
        if (statement.type !== 'ExportNamedDeclaration') continue;
        const declarator = statement.declaration?.declarations?.find(item => item.id.name === name);
        if (declarator) return declarator.init;
    }
    return null;
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Find the initializer an identifier refers to: the closest earlier declaration
 * of that name, otherwise the first one in the file.
 */
export function createVariableResolver(ast) {
    const declarations = new Map();
    walkNodes(ast, node => {
        if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier' || !node.init) return;
        if (!declarations.has(node.id.name)) declarations.set(node.id.name, []);
        declarations.get(node.id.name).push(node.init);
    });
    return (name, position = Infinity) => {
        const candidates = declarations.get(name) || [];
        return candidates.findLast(init => init.end <= position) || candidates[0] || null;
    };
}

/**
 * Create a function that reads literal values from AST nodes without running
 * course code. Properties and items whose value isn't static are left out, or
 * with `keepUnknown` reported as UNKNOWN_VALUE (see readAssessmentQuestions).
 */
function createEvaluator(ast, source, { keepUnknown = false } = {}) {
    const resolveVariable = createVariableResolver(ast);
    const resolving = new Set();

    function evaluateVariable(name, position) {
        const init = resolveVariable(name, position);
        if (!init || resolving.has(init)) return undefined;
        resolving.add(init);
        const value = evaluate(init);
        resolving.delete(init);
        return value;
    }

    function evaluate(node) {
        const value = evaluateNode(node);
        return keepUnknown && value === undefined ? UNKNOWN_VALUE : value;
    }

    function evaluateNode(node) {
        switch (node?.type) {
            case 'Literal':
                return node.regex || node.bigint ? undefined : node.value;
            case 'TemplateLiteral':
                return node.quasis.map((quasi, index) => {
                    const expression = node.expressions[index];
                    if (!expression) return quasi.value.cooked;
                    const value = evaluate(expression);
                    return quasi.value.cooked + (typeof value === 'string' || typeof value === 'number'
                        ? value
                        : `\${${source.slice(expression.start, expression.end)}}`);
                }).join('');
            case 'UnaryExpression': {
                const value = evaluate(node.argument);
                if (node.operator === '-' && typeof value === 'number') return -value;
                if (node.operator === '!' && isKnown(value)) return !value;
                return undefined;
            }
            case 'BinaryExpression': {
                const left = evaluate(node.left);
                const right = evaluate(node.right);
                const isText = typeof left === 'string' || typeof right === 'string';
                return node.operator === '+' && isText && isKnown(left) && isKnown(right)
                    ? left + right
                    : undefined;
            }
            case 'Identifier':
                return evaluateVariable(node.name, node.start);
            case 'ArrayExpression':
                return node.elements.flatMap(element => {
                    if (element?.type !== 'SpreadElement') return [evaluate(element)];
                    const spread = evaluate(element.argument);
                    return Array.isArray(spread) ? spread : [keepUnknown ? UNKNOWN_VALUE : undefined];
                }).filter(value => value !== undefined);
            case 'ObjectExpression': {
                const result = {};
                for (const property of node.properties) {
                    if (property.type === 'SpreadElement') {
                        const spread = evaluate(property.argument);
                        if (isPlainObject(spread)) Object.assign(result, spread);
                        else if (keepUnknown) result[UNKNOWN_VALUE] = true;
                        continue;
                    }
                    const name = propertyName(property);
                    if (name === null || name === '__proto__' || property.kind !== 'init') {
                        if (keepUnknown) result[UNKNOWN_VALUE] = true;
                        continue;
                    }
                    const value = evaluate(property.value);
                    if (value !== undefined) result[name] = value;
                }
                return result;
            }
            default:
                return undefined;
        }
    }

    function isKnown(value) {
        return value !== undefined && value !== UNKNOWN_VALUE;
    }

    evaluate.byName = name => evaluateVariable(name, Infinity);
    return evaluate;
}

// =============================================================================
// LOW-LEVEL UTILITIES
// =============================================================================

// A '/' after one of these characters starts a regex literal, not a division
const REGEX_PRECEDERS = '(,=:[!&|?{};+-*%<>~^';

/**
 * Find the bracket that closes a stretch of JavaScript, skipping strings,
 * comments, regex literals and nested brackets.
 * @param {string} source
 * @param {number} from - Offset just after the opening bracket
 * @param {Array<{start: number, end: number}>} [literals] - Collects the string
 *   and template literals passed over (offsets of their opening and closing quote)
 * @returns {number} Offset of the closing bracket, or -1
 */
export function scanCode(source, from, literals = null) {
    let depth = 0;
    let previous = '{';

    for (let i = from; i < source.length; i++) {
        const char = source[i];
        if (/\s/.test(char)) continue;

        if (char === '"' || char === '\'' || char === '`') {
            const end = char === '`' ? findTemplateEnd(source, i + 1) : findQuoteEnd(source, i + 1, char);
            if (end === -1) return -1;
            literals?.push({ start: i, end });
            i = end;
        } else if (char === '/' && source[i + 1] === '/') {
            const newline = source.indexOf('\n', i);
            if (newline === -1) return -1;
            i = newline;
            continue;
        } else if (char === '/' && source[i + 1] === '*') {
            const close = source.indexOf('*/', i + 2);
            if (close === -1) return -1;
            i = close + 1;
            continue;
        } else if (char === '/' && REGEX_PRECEDERS.includes(previous)) {
            const regex = source.slice(i).match(/^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\//);
            if (regex) i += regex[0].length - 1;
        } else if (char === '{' || char === '[' || char === '(') {
            depth++;
        } else if (char === '}' || char === ']' || char === ')') {
            if (depth === 0) return i;
            depth--;
        }
        previous = char;
    }
    return -1;
}

/** Offset of the backtick closing a template literal whose body starts at `from`, or -1 */
function findTemplateEnd(source, from) {
    for (let i = from; i < source.length; i++) {
        if (source[i] === '\\') i++;
        else if (source[i] === '`') return i;
        else if (source[i] === '$' && source[i + 1] === '{') {
            i = scanCode(source, i + 2);
            if (i === -1) return -1;
        }
    }
    return -1;
}

function findQuoteEnd(source, from, quote) {
    for (let i = from; i < source.length; i++) {
        if (source[i] === '\\') i++;
        else if (source[i] === quote) return i;
    }
    return -1;
}

export function extractObjectLiteral(content, startPos) {
    if (content[startPos] !== '{') return null;
    const end = scanCode(content, startPos + 1);
    return end === -1 ? null : content.slice(startPos, end + 1);
}

export function extractArrayLiteral(content, startPos) {
    if (content[startPos] !== '[') return null;
    const end = scanCode(content, startPos + 1);
    return end === -1 ? null : content.slice(startPos, end + 1);
}

export function findVariableDefinition(content, varName) {
    const regex = new RegExp(`(?:const|let|var)\\s+${varName}\\s*=\\s*\\{`, 'g');
    const match = regex.exec(content);
    if (match) return extractObjectLiteral(content, match.index + match[0].length - 1);
    return null;
}
