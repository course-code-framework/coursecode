/** Default fraction of media that must be consumed for completion. */
export const DEFAULT_MEDIA_COMPLETION_THRESHOLD = 0.95;

/**
 * Normalizes authored media completion thresholds from JS config or data
 * attributes. Values outside the documented 0-1 range fall back to the
 * framework default instead of creating media that can never complete.
 * @param {number|string|null|undefined} value
 * @returns {number}
 */
export function normalizeCompletionThreshold(value) {
    if (value === null || value === undefined) {
        return DEFAULT_MEDIA_COMPLETION_THRESHOLD;
    }

    if (typeof value !== 'number' && typeof value !== 'string') {
        return DEFAULT_MEDIA_COMPLETION_THRESHOLD;
    }

    if (typeof value === 'string' && value.trim() === '') {
        return DEFAULT_MEDIA_COMPLETION_THRESHOLD;
    }

    const parsed = typeof value === 'number' ? value : Number(value.trim());
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1
        ? parsed
        : DEFAULT_MEDIA_COMPLETION_THRESHOLD;
}

/**
 * Detects if a URL is a YouTube video and extracts the video ID.
 * Supports: youtube.com/watch?v=, youtu.be/, youtube.com/embed/
 * @param {string} url
 * @returns {{ type: 'youtube', id: string } | null}
 */
function detectYouTube(url) {
    if (!url) return null;

    // youtube.com/watch?v=VIDEO_ID
    let match = url.match(/(?:youtube\.com\/watch\?v=|youtube\.com\/watch\?.+&v=)([a-zA-Z0-9_-]{11})/);
    if (match) return { type: 'youtube', id: match[1] };

    // youtu.be/VIDEO_ID
    match = url.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
    if (match) return { type: 'youtube', id: match[1] };

    // youtube.com/embed/VIDEO_ID
    match = url.match(/youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/);
    if (match) return { type: 'youtube', id: match[1] };

    return null;
}

/**
 * Detects if a URL is a Vimeo video and extracts the video ID.
 * Supports: vimeo.com/VIDEO_ID, player.vimeo.com/video/VIDEO_ID
 * @param {string} url
 * @returns {{ type: 'vimeo', id: string } | null}
 */
function detectVimeo(url) {
    if (!url) return null;

    // vimeo.com/VIDEO_ID or player.vimeo.com/video/VIDEO_ID
    const match = url.match(/(?:vimeo\.com\/|player\.vimeo\.com\/video\/)(\d+)/);
    if (match) return { type: 'vimeo', id: match[1] };

    return null;
}

/**
 * Detects if URL is an external video platform and returns platform info.
 * @param {string} url
 * @returns {{ type: 'youtube' | 'vimeo', id: string } | null}
 */
export function detectExternalVideo(url) {
    return detectYouTube(url) || detectVimeo(url);
}

/**
 * Short, stable fingerprint of an authored media source (FNV-1a, base 36).
 * @param {string} src
 * @returns {string}
 */
function fingerprintSource(src) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < src.length; i++) {
        hash = Math.imul(hash ^ src.charCodeAt(i), 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

/**
 * Gives every media file its own saved-progress key, so two files that reuse an
 * ID (on different slides, or on one) don't share position or completion.
 *
 * The first file saved under an ID keeps the plain context ID; any other file
 * gets `<contextId>~<fingerprint>`. State saved before this existed has only
 * plain keys, and belongs to the first file that asks for it.
 */
export class MediaKeys {
    constructor(owners = {}) {
        /** @type {Map<string, string>} contextId -> fingerprint of the file that owns the plain key */
        this.owners = new Map(Object.entries(owners));
    }

    /**
     * Gets the key a file's progress is saved under.
     * @param {string} contextId
     * @param {string} [src] - Authored source; omit when the context ID is already unique
     * @param {object} [options]
     * @param {boolean} [options.claim=false] - Take ownership of an unowned plain key
     * @returns {string}
     */
    resolve(contextId, src, { claim = false } = {}) {
        if (!contextId || !src) return contextId;
        const fingerprint = fingerprintSource(src);
        const owner = this.owners.get(contextId);
        if (owner === undefined) {
            if (claim) this.owners.set(contextId, fingerprint);
            return contextId;
        }
        return owner === fingerprint ? contextId : `${contextId}~${fingerprint}`;
    }

    /**
     * Whether a saved key belongs to a context, whichever file it is for.
     * @param {string} key
     * @param {string} contextId
     * @returns {boolean}
     */
    static belongsTo(key, contextId) {
        return key === contextId || key.startsWith(`${contextId}~`);
    }

    toJSON() {
        return Object.fromEntries(this.owners);
    }
}

/**
 * Gets the media players on the same slide as a player, including itself.
 * @param {HTMLElement} container - A player's container element
 * @param {string} componentType - e.g. 'video-player'
 * @returns {HTMLElement[]}
 */
export function getSlidePlayerElements(container, componentType) {
    const root = container.closest?.('#slide-container > *')
        ?? document.getElementById('slide-container')
        ?? document.body;
    const elements = new Set(root.querySelectorAll(`[data-component="${componentType}"]`));
    elements.add(container);
    return [...elements];
}
