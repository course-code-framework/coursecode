/**
 * @file draft-saves.js
 * @description Debounced saving of answers the learner has entered but not
 * submitted. Closing the course or changing slides within the delay would lose
 * the last edit, so waiting saves run at once when either is about to happen.
 */

import { eventBus } from '../core/event-bus.js';

/** Delay between an edit and its save (ms). */
const DRAFT_SAVE_DEBOUNCE_MS = 300;

/** Events that mean "the learner changed an answer", including the custom one
 *  interactions fire for changes with no native event (drag, reorder, click). */
export const RESPONSE_CHANGE_EVENT = 'interaction-response-change';
export const DRAFT_EVENTS = ['change', 'input', RESPONSE_CHANGE_EVENT];

/** @type {Map<string, { timer: number, save: function(): void }>} */
const pending = new Map();
let isListening = false;

/**
 * Saves a draft after a short pause in editing.
 * @param {string} key - Identifies the answer; a newer save replaces a waiting one
 * @param {function(): void} save - Must store synchronously, to work while the page closes
 */
export function scheduleDraftSave(key, save) {
    if (!isListening) {
        isListening = true;
        eventBus.on('state:beforeSave', flushDraftSaves);
        eventBus.on('navigation:beforeChange', flushDraftSaves);
    }
    cancelDraftSave(key);
    const run = () => {
        cancelDraftSave(key);
        save();
    };
    pending.set(key, { timer: setTimeout(run, DRAFT_SAVE_DEBOUNCE_MS), save: run });
}

/** Drops a waiting save, so it can't overwrite a newer explicit one. */
export function cancelDraftSave(key) {
    clearTimeout(pending.get(key)?.timer);
    pending.delete(key);
}

/** Runs every waiting save now. */
export function flushDraftSaves() {
    [...pending.values()].forEach(({ save }) => save());
}
