import {
    validateAgainstSchema,
    createInteractionEventHandler,
    renderInteractionControls,
    renderFeedbackContainer,
    displayFeedback,
    clearFeedback,
    validateContainer,
    escapeCssSelector,
    registerCoreInteraction,
    completeInteraction,
    normalizeInitialResponse,
    notifyResponseChange,
    parseResponse
} from './interaction-base.js';
import { toAttributeText } from '../../utilities/utilities.js';

// Metadata for matching interaction type
export const metadata = {
    creator: 'createMatchingQuestion',
    scormType: 'matching',
    showCheckAnswer: true,
    isAnswered: (response) => {
        if (!response || typeof response !== 'object') return false;
        return Object.keys(response).length > 0 && Object.values(response).some(val => val && String(val).trim().length > 0);
    },
    getCorrectAnswer: (config) => {
        if (!config.pairs || !Array.isArray(config.pairs)) {
            return '';
        }
        return JSON.stringify(config.pairs.reduce((acc, pair) => {
            acc[pair.id] = pair.match;
            return acc;
        }, {}));
    },
    formatCorrectAnswer: (question, correctAnswer) => {
        let html = '';
        if (question.pairs && Array.isArray(question.pairs)) {
            html += '<ul class="list-disc pl-4 m-0">';
            question.pairs.forEach(pair => {
                const matchText = pair.match || '';
                html += `<li class="correct-item">${pair.text} → ${matchText}</li>`;
            });
            html += '</ul>';
        } else {
            html += `<p class="correct-item">${correctAnswer}</p>`;
        }
        return html;
    },
    formatUserResponse: (question, response) => {
        let html = '';
        try {
            const userMatches = typeof response === 'string' ? JSON.parse(response) : response;
            if (question.pairs && Array.isArray(question.pairs)) {
                html += '<ul class="list-disc pl-4 m-0">';
                question.pairs.forEach(pair => {
                    const matched = userMatches[pair.id] || '(not matched)';
                    html += `<li class="response-item">${pair.text} → ${matched}</li>`;
                });
                html += '</ul>';
            } else {
                html += `<p class="response-item">${JSON.stringify(userMatches)}</p>`;
            }
        } catch (_error) {
            html += `<p class="response-item">${response}</p>`;
        }
        return html;
    }
};

// Schema for validation, linting, and AI-assisted authoring
export const schema = {
    type: 'matching',
    description: 'Match source items to their correct targets',
    scormType: 'matching',
    example: `<div class="interaction matching-interaction matching-deferred" data-interaction-id="demo-matching">
  <div class="question-prompt"><h3>Match each item to its pair</h3></div>
  <div class="matching-container">
    <div class="matching-column matching-items">
      <h4 class="matching-column-header">Items</h4>
      <div class="matching-list">
        <button type="button" class="matching-item matched" data-item-id="p1" style="--pair-color: #9333ea;" disabled><span class="matching-item-text">HTML</span></button>
        <button type="button" class="matching-item" data-item-id="p2"><span class="matching-item-text">CSS</span></button>
        <button type="button" class="matching-item" data-item-id="p3"><span class="matching-item-text">JavaScript</span></button>
      </div>
    </div>
    <div class="matching-column matching-targets">
      <h4 class="matching-column-header">Matches</h4>
      <div class="matching-list">
        <button type="button" class="matching-target" data-match-id="p3"><span class="matching-target-text">Interactivity</span></button>
        <button type="button" class="matching-target matched" data-match-id="p1" style="--pair-color: #9333ea;" disabled><span class="matching-target-text">Structure</span></button>
        <button type="button" class="matching-target" data-match-id="p2"><span class="matching-target-text">Styling</span></button>
      </div>
    </div>
  </div>
</div>`,
    properties: {
        pairs: {
            type: 'array',
            required: true,
            minItems: 2,
            description: 'Items and their matching target text',
            itemSchema: {
                id: { type: 'string', required: true },
                text: { type: 'string', required: true },
                match: { type: 'string', required: true }
            }
        },
        feedbackMode: {
            type: 'string',
            enum: ['immediate', 'deferred'],
            default: 'deferred',
            description: 'When to show match feedback'
        }
    }
};

/**
 * Creates a matching question interaction
 * @param {Object} config - Configuration object
 * @param {string} config.id - Unique identifier
 * @param {string} config.prompt - Question prompt
 * @param {Array} config.pairs - Array of {id, text, match} pairs
 * @param {Object} config.feedback - Optional feedback messages
 * @param {boolean} config.controlled - Whether to use controlled mode
 * @param {string} config.feedbackMode - 'immediate' | 'deferred' (default: 'deferred')
 *   - immediate: Green/red feedback on each match, no check button
 *   - deferred: Visual connections, check all at once with smart feedback
 * @returns {Object} Question object with render, evaluate, checkAnswer, reset, getResponse, setResponse methods
 */
export function createMatchingQuestion(config) {
    validateAgainstSchema(config, schema);

    const {
        id,
        prompt,
        pairs,
        controlled = false,
        feedbackMode = 'deferred'
    } = config;

    // Validate pairs array
    if (!Array.isArray(pairs) || pairs.length === 0) {
        throw new Error(`Matching question "${id}" must have at least one pair`);
    }

    // Validate pair structure
    pairs.forEach((pair, index) => {
        if (!pair.id || !pair.text || !pair.match) {
            throw new Error(`Matching question "${id}" pair at index ${index} must have id, text, and match properties`);
        }
    });

    let _container = null;
    let _pairsData = null;
    const _colors = ['#9333ea', '#ec4899', '#f59e0b', '#3b82f6', '#6366f1', '#8b5cf6', '#06b6d4', '#14b8a6'];

    const questionObj = {
        id,
        type: 'matching',
        pairs,
        feedbackMode,

        render: (container, initialResponse = null) => {
            validateContainer(container, id);
            _container = container;

            // Create shuffled match options (right column)
            const matchOptions = pairs.map(p => ({ id: p.id, match: p.match }));
            shuffleArray(matchOptions);

            // Store pairs data for later reference
            _pairsData = {
                items: pairs.map(p => ({ id: p.id, text: p.text })),
                matches: matchOptions,
                correctAnswers: pairs.reduce((acc, p) => {
                    acc[p.id] = p.match;
                    return acc;
                }, {})
            };

            const modeClass = feedbackMode === 'immediate' ? 'matching-immediate' : 'matching-deferred';
            const instructionText = feedbackMode === 'immediate'
                ? 'Click an item on the left, then its correct match on the right.'
                : 'Click an item on the left, then click its match on the right.';

            let html = `
                <div class="interaction matching-interaction ${modeClass}" data-interaction-id="${id}" data-feedback-mode="${feedbackMode}">
                    <div class="question-prompt">
                        <h3>${prompt}</h3>
                        <p class="matching-instruction">${instructionText}</p>
                    </div>
                    <div class="matching-container">
                        <div class="matching-column matching-items">
                            <h4 class="matching-column-header">Items</h4>
                            <div class="matching-list">
            `;

            pairs.forEach((pair) => {
                html += `
                    <button type="button" 
                            class="matching-item" 
                            data-item-id="${pair.id}" 
                            data-testid="${id}-match-item-${pair.id}"
                            aria-label="Match item: ${toAttributeText(pair.text)}">
                        <span class="matching-item-text">${pair.text}</span>
                        ${feedbackMode === 'immediate' ? '<span class="matching-feedback-icon" aria-hidden="true"></span>' : ''}
                    </button>
                `;
            });

            html += `
                            </div>
                        </div>
                        <div class="matching-column matching-targets">
                            <h4 class="matching-column-header">Matches</h4>
                            <div class="matching-list">
            `;

            matchOptions.forEach((option) => {
                html += `
                    <button type="button" 
                            class="matching-target" 
                            data-match-id="${option.id}" 
                            data-testid="${id}-match-target-${option.id}"
                            aria-label="Match target: ${toAttributeText(option.match)}">
                        <span class="matching-target-text">${option.match}</span>
                        ${feedbackMode === 'deferred' ? '<span class="matching-connection-indicator" aria-hidden="true"></span>' : ''}
                    </button>
                `;
            });

            html += `
                            </div>
                        </div>
                    </div>
                    ${feedbackMode === 'deferred' ? renderInteractionControls(id, controlled) : ''}
                    ${renderFeedbackContainer(id)}
                </div>
            `;

            container.innerHTML = html;

            // Setup interaction state and handlers
            const recordConfig = {
                ...config,
                scormType: 'matching',
                correctPattern: JSON.stringify(_pairsData.correctAnswers)
            };

            // Immediate mode has no Check Answer button: the last correct match
            // completes the question.
            const onAllMatched = () => {
                if (controlled) return;
                const evaluation = questionObj.checkAnswer();
                completeInteraction(recordConfig, evaluation, container.querySelector('.matching-interaction'));
            };
            setupMatchingInteraction(container, _pairsData, feedbackMode, _colors, onAllMatched);

            // Attach event handler only in uncontrolled mode AND deferred mode
            if (!controlled && feedbackMode === 'deferred') {
                container.addEventListener('click', createInteractionEventHandler(questionObj, recordConfig));
            }

            const initialMatches = parseResponse(normalizeInitialResponse(initialResponse), 'object');
            if (initialMatches) {
                questionObj.setResponse(initialMatches);
            }
        },

        evaluate: (matches) => {
            if (!matches || typeof matches !== 'object') {
                return {
                    score: 0,
                    correct: false,
                    results: [],
                    response: JSON.stringify({}),
                    error: 'Invalid matches format'
                };
            }

            let correct = 0;
            const results = [];

            pairs.forEach(pair => {
                const userAnswer = matches[pair.id];
                const correctAnswer = pair.match;
                const isCorrect = userAnswer && correctAnswer &&
                    userAnswer.trim() === correctAnswer.trim();

                if (isCorrect) correct++;
                results.push({
                    itemId: pair.id,
                    userAnswer: userAnswer || null,
                    correctAnswer: pair.match,
                    correct: isCorrect
                });
            });

            return {
                score: correct / pairs.length,
                correct: correct === pairs.length,
                results,
                response: JSON.stringify(matches)
            };
        },

        checkAnswer: () => {
            validateContainer(_container, id);

            const matches = questionObj.getResponse();
            const evaluation = questionObj.evaluate(matches);

            // Show visual feedback on items
            if (feedbackMode === 'deferred') {
                visuallyShowResults(_container, evaluation.results);
            }

            if (evaluation.correct) {
                const feedbackMsg = config.feedback?.correct || 'Excellent! All matches are correct.';
                displayFeedback(_container, id, feedbackMsg, 'correct');
            } else {
                const feedbackMsg = config.feedback?.incorrect || `${Math.round(evaluation.score * 100)}% correct. Review your matches.`;
                displayFeedback(_container, id, feedbackMsg, 'incorrect');
            }

            return evaluation;
        },

        reset: () => {
            validateContainer(_container, id);
            _container._matchingState?.finishFlash?.();

            // Clear all visual states
            _container.querySelectorAll('.matching-item, .matching-target').forEach(el => {
                el.classList.remove('selected', 'matched', 'correct', 'incorrect', 'flash-incorrect');
                el.disabled = false;
                el.style.removeProperty('--pair-color');
                el.style.removeProperty('--selection-color');
            });

            clearFeedback(_container, id);

            // Reset internal state
            const stateData = _container._matchingState;
            if (stateData) {
                stateData.matches = {};
                stateData.selectedItem = null;
                stateData.selectedTarget = null;
                stateData.colorIndex = 0;
                updateMatchLabels(_container, stateData);
            }
        },

        getResponse: () => {
            validateContainer(_container, id);
            const state = _container._matchingState;
            if (!state) return {};

            return Object.fromEntries(Object.entries(state.matches).map(([itemId, targetId]) => [
                itemId,
                _pairsData.correctAnswers[targetId]
            ]));
        },

        setResponse: (matches) => {
            validateContainer(_container, id);

            // Accept { itemId: matchText }, or the automation API's
            // [{ source: itemId, target: targetId or matchText }]
            const entries = Array.isArray(matches)
                ? matches.filter(m => m?.source && m?.target).map(m => [m.source, m.target])
                : Object.entries(matches && typeof matches === 'object' ? matches : {});

            if (!matches || typeof matches !== 'object') {
                throw new Error(`setResponse expects an object for matching question "${id}"`);
            }

            questionObj.reset();

            const state = _container._matchingState;
            if (!state) return;

            entries.forEach(([itemId, answer]) => {
                const item = findItem(_container, itemId);
                const targetId = resolveTargetId(_pairsData, state, itemId, answer, Array.isArray(matches));
                const target = targetId && findTarget(_container, targetId);
                if (!item || !target) return;

                state.matches[itemId] = targetId;
                item.classList.add('matched');
                target.classList.add('matched');

                // Mirror live matching: immediate mode locks a pair once it is
                // confirmed correct; deferred mode keeps pairs re-matchable, so
                // a restored response must stay interactive.
                if (feedbackMode === 'immediate') {
                    if (isCorrectMatch(_pairsData, itemId, targetId)) {
                        [item, target].forEach(el => {
                            el.classList.add('correct');
                            el.disabled = true;
                        });
                    }
                } else {
                    const color = _colors[state.colorIndex % _colors.length];
                    item.style.setProperty('--pair-color', color);
                    target.style.setProperty('--pair-color', color);
                    state.colorIndex++;
                }
            });
            updateMatchLabels(_container, state);
        },

        getCorrectAnswer: () => {
            return pairs.reduce((acc, pair) => {
                acc[pair.id] = pair.match;
                return acc;
            }, {});
        }
    };

    // For uncontrolled interactions, register with the central registry for lifecycle mgmt
    if (!controlled) {
        registerCoreInteraction(config, questionObj);
    }

    return questionObj;
}

/**
 * Shuffles array in place
 */
function shuffleArray(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

/** Finds the left-column button for a pair id. */
function findItem(container, itemId) {
    return container.querySelector(`.matching-item[data-item-id="${escapeCssSelector(itemId)}"]`);
}

/** Finds the right-column button for a pair id. */
function findTarget(container, targetId) {
    return container.querySelector(`.matching-target[data-match-id="${escapeCssSelector(targetId)}"]`);
}

/** Text of an author string that may contain markup, as the learner sees it. */
function toPlainText(html) {
    const template = document.createElement('template');
    template.innerHTML = String(html);
    return template.content.textContent.replace(/\s+/g, ' ').trim();
}

/**
 * Whether a target answers an item. Pairs may share the same match text (e.g.
 * several items that all match "Fruit"), so any target with that text counts.
 */
function isCorrectMatch(pairsData, itemId, targetId) {
    const { correctAnswers } = pairsData;
    return itemId === targetId ||
        (correctAnswers[targetId] !== undefined && correctAnswers[itemId]?.trim() === correctAnswers[targetId].trim());
}

/**
 * Finds the target id for an answer given as match text or, from the automation
 * API, as a target id. Prefers the item's own target, then any free target with
 * the same text, so items sharing a match text each get their own.
 */
function resolveTargetId(pairsData, state, itemId, answer, allowId) {
    if (allowId && pairsData.matches.some(option => option.id === answer)) {
        return answer;
    }
    const used = new Set(Object.values(state.matches));
    const wanted = toPlainText(answer);
    const candidates = pairsData.matches.filter(option => !used.has(option.id) && toPlainText(option.match) === wanted);
    return (candidates.find(option => option.id === itemId) || candidates[0])?.id;
}

/** Removes a pair's matched/checked look from one of its buttons. */
function clearMatchStyles(el) {
    if (!el) return;
    el.classList.remove('matched', 'correct');
    el.style.removeProperty('--pair-color');
}

/** Removes an item's match from state and clears both of its buttons. */
function unmatch(container, state, itemId) {
    const targetId = state.matches[itemId];
    if (targetId === undefined) return;
    delete state.matches[itemId];
    clearMatchStyles(findItem(container, itemId));
    clearMatchStyles(findTarget(container, targetId));
}

/**
 * Keeps accessible names in step with the pairing, which is otherwise only
 * shown by color.
 */
function updateMatchLabels(container, state) {
    const textIn = (el, selector) => visibleText(el.querySelector(selector));
    const itemByTarget = Object.fromEntries(Object.entries(state.matches).map(([itemId, targetId]) => [targetId, itemId]));

    container.querySelectorAll('.matching-item').forEach(item => {
        const target = findTargetOrNull(container, state.matches[item.dataset.itemId]);
        const suffix = target ? `, matched with ${textIn(target, '.matching-target-text')}` : '';
        item.setAttribute('aria-label', `Match item: ${textIn(item, '.matching-item-text')}${suffix}`);
        item.setAttribute('aria-pressed', String(item === state.selectedItem));
    });
    container.querySelectorAll('.matching-target').forEach(target => {
        const itemId = itemByTarget[target.dataset.matchId];
        const item = itemId === undefined ? null : findItem(container, itemId);
        const suffix = item ? `, matched with ${textIn(item, '.matching-item-text')}` : '';
        target.setAttribute('aria-label', `Match target: ${textIn(target, '.matching-target-text')}${suffix}`);
        target.setAttribute('aria-pressed', String(target === state.selectedTarget));
    });
}

function visibleText(el) {
    return (el?.textContent || '').replace(/\s+/g, ' ').trim();
}

function findTargetOrNull(container, targetId) {
    return targetId === undefined ? null : findTarget(container, targetId);
}

/**
 * Visually show results for deferred feedback mode. Correct pairs turn green;
 * incorrect ones flash red, then come apart so the learner can try again.
 */
function visuallyShowResults(container, results) {
    const state = container._matchingState;
    if (!state) return;
    state.finishFlash?.();

    const flashing = [];
    results.forEach(result => {
        const item = findItem(container, result.itemId);
        const target = findTargetOrNull(container, state.matches[result.itemId]);
        const buttons = [item, target].filter(Boolean);

        if (result.correct) {
            buttons.forEach(el => {
                el.classList.remove('matched');
                el.classList.add('correct');
            });
        } else {
            buttons.forEach(el => el.classList.add('flash-incorrect'));
            flashing.push({ itemId: result.itemId, buttons });
        }
    });
    if (!flashing.length) return;

    // Also run early by the next click, reset or restore, so a delayed cleanup
    // can never undo a match the learner has made since.
    let timer = null;
    state.finishFlash = () => {
        clearTimeout(timer);
        state.finishFlash = null;
        flashing.forEach(({ itemId, buttons }) => {
            buttons.forEach(el => el.classList.remove('flash-incorrect'));
            unmatch(container, state, itemId);
        });
        updateMatchLabels(container, state);
    };
    timer = setTimeout(() => state.finishFlash?.(), 1000);
}

/**
 * Sets up the matching interaction state and click handlers. The options are
 * native buttons, so Enter and Space arrive here as clicks.
 */
function setupMatchingInteraction(container, pairsData, feedbackMode, colors, onAllMatched) {
    container._matchingState = {
        matches: {}, // item id -> target id
        selectedItem: null,
        selectedTarget: null,
        colorIndex: 0,
        finishFlash: null
    };

    container.addEventListener('click', (event) => {
        const state = container._matchingState;
        const button = event.target.closest('.matching-item, .matching-target');
        if (!button || button.disabled) return;

        state.finishFlash?.();

        const isItem = button.classList.contains('matching-item');
        const item = isItem ? button : state.selectedItem;
        const target = isItem ? state.selectedTarget : button;

        if (item && target) {
            performMatch(container, state, item, target, pairsData, feedbackMode, colors);
        } else {
            const matchedItemId = isItem
                ? (button.dataset.itemId in state.matches ? button.dataset.itemId : undefined)
                : Object.keys(state.matches).find(itemId => state.matches[itemId] === button.dataset.matchId);

            if (matchedItemId !== undefined) {
                unmatch(container, state, matchedItemId);
                notifyResponseChange(container);
            } else {
                selectButton(container, state, button, isItem, feedbackMode, colors);
            }
        }
        updateMatchLabels(container, state);

        if (feedbackMode === 'immediate' && item && target &&
            Object.keys(state.matches).length === pairsData.items.length) {
            onAllMatched();
        }
    });
}

/** Marks a button as the first half of a new match. */
function selectButton(container, state, button, isItem, feedbackMode, colors) {
    state.selectedItem = isItem ? button : null;
    state.selectedTarget = isItem ? null : button;

    // In deferred mode, set the color FIRST before any class changes
    if (feedbackMode === 'deferred') {
        button.style.setProperty('--selection-color', colors[state.colorIndex % colors.length]);
    }

    container.querySelectorAll('.matching-item, .matching-target').forEach(el => {
        el.classList.toggle('selected', el === button);
        if (el !== button) {
            el.style.removeProperty('--selection-color');
        }
    });
}

function performMatch(container, state, item, target, pairsData, feedbackMode, colors) {
    const itemId = item.dataset.itemId;
    const targetId = target.dataset.matchId;

    state.selectedItem = null;
    state.selectedTarget = null;

    // Immediate feedback mode: only correct pairs stick
    if (feedbackMode === 'immediate') {
        item.classList.remove('selected');
        target.classList.remove('selected');

        if (isCorrectMatch(pairsData, itemId, targetId)) {
            [item, target].forEach(el => {
                el.classList.add('matched', 'correct');
                el.disabled = true;
            });
            state.matches[itemId] = targetId;
            notifyResponseChange(container);
        } else {
            // Flash red
            [item, target].forEach(el => el.classList.add('incorrect'));
            setTimeout(() => {
                [item, target].forEach(el => el.classList.remove('incorrect'));
            }, 600);
        }
        return;
    }

    // Deferred feedback mode - allow any match with color coding. Free both
    // buttons from any pair they were already part of.
    unmatch(container, state, itemId);
    Object.keys(state.matches)
        .filter(otherId => state.matches[otherId] === targetId)
        .forEach(otherId => unmatch(container, state, otherId));

    const color = colors[state.colorIndex % colors.length];
    state.colorIndex++;

    [item, target].forEach(el => {
        // Set the shared color before the class changes to prevent focus flicker
        el.style.setProperty('--selection-color', color);
        el.style.setProperty('--pair-color', color);
        el.classList.remove('selected');
        el.classList.add('matched');
    });

    state.matches[itemId] = targetId;
    notifyResponseChange(container);
}
