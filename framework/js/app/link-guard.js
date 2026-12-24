/**
 * @file link-guard.js
 * @description Decides which links the global anchor guard in main.js may let through.
 */

/**
 * Whether activating a link leaves the course page loaded: email and phone
 * links, and downloads the browser will honour (it ignores `download` on
 * cross-origin links and navigates instead).
 * @param {HTMLAnchorElement} anchor
 * @returns {boolean}
 */
export function keepsCourseLoaded(anchor) {
    if (isContactLink(anchor)) return true;
    if (!anchor.hasAttribute('download') || !anchor.getAttribute('href')) return false;
    return anchor.protocol === 'data:' || anchor.protocol === 'blob:' || anchor.origin === window.location.origin;
}

/**
 * Whether a link opens the learner's email or phone app.
 * @param {HTMLAnchorElement} anchor
 * @returns {boolean}
 */
export function isContactLink(anchor) {
    return anchor.protocol === 'mailto:' || anchor.protocol === 'tel:';
}
