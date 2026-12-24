/**
 * Narration Parser - shared static-analysis utilities for narration sources.
 *
 * Used by both:
 *   - framework/scripts/generate-narration.js (audio generation + cache writes)
 *   - lib/build-linter.js                     (stale narration detection)
 *
 * Pure: no TTS calls, no audio I/O. Safe to import in any Node context.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// Reserved keys for voice settings (not narration content)
export const VOICE_SETTING_KEYS = [
    'voice_id', 'model_id', 'stability', 'similarity_boost',
    'voice', 'model', 'speed', 'rate', 'pitch', 'style'
];

/**
 * MD5 hash of arbitrary string content. Matches the generator's algorithm so
 * the linter can recompute hashes and compare against `.narration-cache.json`.
 */
export function hashContent(content) {
    return crypto.createHash('md5').update(content).digest('hex');
}

/**
 * Compute the cache key for a narration item, matching the generator's format.
 * `slide` key uses the bare source path; other keys are suffixed with `#key`.
 */
export function narrationCacheKey(sourceSrc, itemKey) {
    return itemKey === 'slide' ? sourceSrc : `${sourceSrc}#${itemKey}`;
}

/**
 * Compute the audio output path for a narration item.
 */
export function narrationAudioPath(audioDir, baseName, itemKey) {
    return itemKey === 'slide'
        ? path.join(audioDir, `${baseName}.mp3`)
        : path.join(audioDir, `${baseName}--${itemKey}.mp3`);
}

/**
 * Load the narration cache file. Returns {} if missing or unreadable.
 */
export function loadNarrationCache(cacheFile) {
    if (!fs.existsSync(cacheFile)) return {};
    try {
        return JSON.parse(fs.readFileSync(cacheFile, 'utf-8'));
    } catch {
        return {};
    }
}

/**
 * Extract narration export from a slide file using static analysis.
 * This avoids importing the module (which would fail due to browser-only deps).
 *
 * Returns null if no narration export is present, otherwise an array of items:
 *   [{ key, text, settings, outputPath }]
 *
 * @param {string} filePath - Absolute path to slide JS file.
 * @param {string} baseName - File stem used to derive output filenames.
 * @param {string} audioDir - Directory where .mp3 files are written.
 */
export function parseSlideNarration(filePath, baseName, audioDir) {
    const content = fs.readFileSync(filePath, 'utf-8');
    const start = findNarrationValue(content);
    if (start === -1) return null;

    // Case 1: string or template literal — export const narration = `text`;
    const literal = readString(content, start);
    if (literal) {
        return [{
            key: 'slide',
            text: literal.value.trim(),
            settings: {},
            outputPath: narrationAudioPath(audioDir, baseName, 'slide')
        }];
    }

    // Case 2: object — multi-key or { text, ...settings }
    if (content[start] === '{') {
        return parseNarrationObject(content.slice(start), baseName, audioDir);
    }

    return null;
}

/** Index of the value in `export const narration = <value>`, or -1. */
function findNarrationValue(content) {
    const exportRegex = /^[ \t]*export\s+const\s+narration\s*=/gm;
    let match;
    while ((match = exportRegex.exec(content)) !== null) {
        const before = content.slice(0, match.index);
        const commentStart = before.lastIndexOf('/*');
        // Only a comment opening its own line counts: slides contain strings like 'image/*'
        const inComment = commentStart > before.lastIndexOf('*/') &&
            /(^|\n)[ \t]*$/.test(before.slice(0, commentStart));
        if (!inComment) return skipTrivia(content, exportRegex.lastIndex);
    }
    return -1;
}

/** Skip whitespace and comments. */
function skipTrivia(src, index) {
    const trivia = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y;
    trivia.lastIndex = index;
    trivia.exec(src);
    return trivia.lastIndex;
}

/**
 * Read a quoted or template string (including 'a' + 'b' concatenation).
 * Returns { value, end } or null when there is no complete string at index.
 */
function readString(src, index) {
    const quote = src[index];
    if (quote !== '`' && quote !== '"' && quote !== "'") return null;

    let value = '';
    let i = index + 1;
    while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\') {
            const [raw, replacement] = readEscape(src, i);
            value += replacement;
            i += raw.length;
        } else {
            value += src[i++];
        }
    }
    if (i >= src.length) return null;

    const afterQuote = i + 1;
    const next = skipTrivia(src, afterQuote);
    if (src[next] === '+') {
        const rest = readString(src, skipTrivia(src, next + 1));
        if (rest) return { value: value + rest.value, end: rest.end };
    }
    return { value, end: afterQuote };
}

function readEscape(src, index) {
    const unicode = /\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2}))/iy;
    unicode.lastIndex = index;
    const match = unicode.exec(src);
    if (match) {
        return [match[0], String.fromCodePoint(parseInt(match[1] || match[2] || match[3], 16))];
    }
    const raw = src.startsWith('\\\r\n', index) ? '\\\r\n' : src.slice(index, index + 2);
    const simple = { n: '\n', t: '\t', r: '\r', '\n': '', '\r': '' };
    return [raw, simple[raw[1]] ?? raw.slice(1)];
}

/**
 * Collect the key/value pairs of an object literal, including nested objects.
 * Values that are neither strings nor numbers are skipped.
 */
function readObjectEntries(src, index, entries = [], depth = 0) {
    let i = index + 1;
    while (i < src.length) {
        i = skipTrivia(src, i);
        if (src[i] === '}') return { entries, end: i + 1 };

        const keyString = readString(src, i);
        const keyRegex = /[\w$]+/y;
        keyRegex.lastIndex = i;
        const key = keyString ? keyString.value : keyRegex.exec(src)?.[0];
        const afterKey = key === undefined ? i : skipTrivia(src, keyString ? keyString.end : keyRegex.lastIndex);
        if (key === undefined || src[afterKey] !== ':') {
            i = Math.max(afterKey, i + 1);
            continue;
        }

        i = skipTrivia(src, afterKey + 1);
        const string = readString(src, i);
        if (string) {
            entries.push({ key, value: string.value, depth });
            i = string.end;
        } else if (src[i] === '{') {
            i = readObjectEntries(src, i, entries, depth + 1).end;
        } else {
            const raw = /[^,}\n]*/y;
            raw.lastIndex = i;
            const value = raw.exec(src)[0].trim();
            if (/^[-+]?[\d.]+$/.test(value)) entries.push({ key, value, depth, numeric: true });
            i = raw.lastIndex;
        }
    }
    return { entries, end: i };
}

/** 'language' is also a plausible modal/tab ID, so only a language code counts as a setting. */
function isVoiceSetting({ key, value }) {
    return VOICE_SETTING_KEYS.includes(key) ||
        (key === 'language' && /^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(value));
}

/**
 * Parse a narration object literal with multiple keys and/or voice settings.
 * Handles: { slide: `...`, 'modal-id': `...`, voice_id: '...' }
 *      and { text: `...`, voice_id: '...' }
 */
export function parseNarrationObject(objectStr, baseName, audioDir) {
    const { entries } = readObjectEntries(objectStr, objectStr.indexOf('{'));

    // Fixed key order: settings are part of the cached content hash
    const settingOrder = [
        'voice_id', 'voice', 'model_id', 'model', 'stability',
        'similarity_boost', 'speed', 'rate', 'pitch', 'style', 'language'
    ];
    const globalSettings = {};
    for (const key of settingOrder) {
        const entry = entries.find(e => e.key === key && isVoiceSetting(e) && e.value);
        if (entry) globalSettings[key] = entry.value;
    }

    // { text: `...` } single narration with settings
    const single = entries.find(e => e.key === 'text' && e.depth === 0 && !e.numeric);
    if (single && !entries.some(e => e.key === 'slide')) {
        return [{
            key: 'slide',
            text: single.value.trim(),
            settings: globalSettings,
            outputPath: narrationAudioPath(audioDir, baseName, 'slide')
        }];
    }

    const results = [];
    for (const entry of entries) {
        const { key, value } = entry;
        if (entry.numeric || isVoiceSetting(entry) || key === 'text') continue;
        if (results.some(r => r.key === key)) continue;
        results.push({
            key,
            text: value.trim(),
            settings: { ...globalSettings },
            outputPath: narrationAudioPath(audioDir, baseName, key)
        });
    }

    return results.length > 0 ? results : null;
}

/**
 * Classify the freshness of a single narration item. Pure function — caller
 * supplies the parsed item, the cached hash, and the audio file existence flag.
 *
 * Returns one of:
 *   'ok'      - audio exists AND cached hash matches current text+settings
 *   'stale'   - audio exists AND cached hash differs (or no cache entry)
 *   'missing' - text defined but audio file does not exist
 *   'unknown' - audio exists but no cache file at all (can't determine; caller
 *               typically suppresses these to avoid noise on fresh clones)
 */
export function classifyNarrationFreshness({ item, cachedHash, audioExists, cacheLoaded }) {
    const currentHash = hashContent(item.text + JSON.stringify(item.settings || {}));

    if (!audioExists) return 'missing';
    if (!cacheLoaded) return 'unknown';
    if (cachedHash === currentHash) return 'ok';
    return 'stale';
}
