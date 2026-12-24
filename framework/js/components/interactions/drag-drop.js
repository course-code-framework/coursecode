import { logger } from '../../utilities/logger.js';
import {
    validateAgainstSchema,
    createInteractionEventHandler,
    renderInteractionControls,
    displayFeedback,
    clearFeedback,
    normalizeInitialResponse,
    validateContainer,
    escapeCssSelector,
    registerCoreInteraction,
    parseResponse,
    resolveFeedbackMessage,
    notifyResponseChange
} from './interaction-base.js';
import { escapeHTML, toAttributeText } from '../../utilities/utilities.js';

/**
 * Lists each zone with the items placed in it, for the results screen.
 * @param {object} question - Question config (items, dropZones)
 * @param {object} placements - Map of itemId to zoneId
 * @param {string} itemClass - Class for each list entry
 */
function renderPlacementList(question, placements, itemClass) {
    const itemName = (itemId) => question.items?.find(item => item.id === itemId)?.content ?? escapeHTML(String(itemId));

    const rows = (question.dropZones || []).map(zone => {
        const placed = Object.keys(placements).filter(itemId => placements[itemId] === zone.id);
        return placed.length
            ? `<li class="${itemClass}"><strong>${zone.label}:</strong> ${placed.map(itemName).join(', ')}</li>`
            : '';
    }).join('');

    return rows ? `<ul class="list-disc pl-4 m-0">${rows}</ul>` : `<p class="${itemClass}">No items placed</p>`;
}

// Metadata for drag-drop interaction type
export const metadata = {
    creator: 'createDragDropQuestion',
    scormType: 'other',
    showCheckAnswer: true,
    isAnswered: (response) => {
        if (!response || typeof response !== 'object') return false;
        return Object.keys(response).length > 0;
    },
    getCorrectAnswer: (config) => {
        const correctPlacements = {};
        if (config.dropZones && Array.isArray(config.dropZones)) {
            config.dropZones.forEach(zone => {
                if (zone.accepts && Array.isArray(zone.accepts)) {
                    zone.accepts.forEach(itemId => {
                        correctPlacements[itemId] = zone.id;
                    });
                }
            });
        }
        return JSON.stringify(correctPlacements);
    },
    formatCorrectAnswer: (question, _correctAnswer) => {
        return renderPlacementList(question, JSON.parse(metadata.getCorrectAnswer(question)), 'correct-item');
    },
    formatUserResponse: (question, response) => {
        try {
            return renderPlacementList(question, parseResponse(response || null, 'object') || {}, 'response-item');
        } catch (_error) {
            return `<p class="response-item">${escapeHTML(String(response))}</p>`;
        }
    }
};

// Schema for validation, linting, and AI-assisted authoring
export const schema = {
    type: 'drag-drop',
    description: 'Drag items into categorized drop zones',
    scormType: 'matching',
    example: `<div class="interaction drag-drop" data-interaction-id="demo-dd">
  <div class="question-prompt"><h3>Match items to their categories</h3></div>
  <div class="drag-drop-container">
    <div class="drag-items"><h4>Drag these items:</h4>
      <div class="drag-item" draggable="true" data-item-id="a">HTML</div>
      <div class="drag-item" draggable="true" data-item-id="b">CSS</div>
      <div class="drag-item" draggable="true" data-item-id="c">JavaScript</div>
    </div>
    <div class="drop-zones"><h4>Drop into correct zones:</h4>
      <div class="drop-zone" data-zone-id="structure"><div class="zone-label">Structure</div><div class="zone-content"></div></div>
      <div class="drop-zone" data-zone-id="style"><div class="zone-label">Styling</div><div class="zone-content"></div></div>
      <div class="drop-zone" data-zone-id="behavior"><div class="zone-label">Behavior</div><div class="zone-content"></div></div>
    </div>
  </div>
  <div class="interaction-controls"><button class="btn btn-primary" disabled>Check Answer</button></div>
</div>`,
    properties: {
        items: {
            type: 'array',
            required: true,
            minItems: 1,
            description: 'Draggable items',
            itemSchema: {
                id: { type: 'string', required: true },
                content: { type: 'string', required: true }
            }
        },
        dropZones: {
            type: 'array',
            required: true,
            minItems: 1,
            description: 'Drop target zones',
            itemSchema: {
                id: { type: 'string', required: true },
                label: { type: 'string', required: true },
                accepts: { type: 'array', required: true, minItems: 1 },
                maxItems: { type: 'number' }
            }
        }
    }
};

export function createDragDropQuestion(config) {
    validateAgainstSchema(config, schema);

    const { id, prompt, items, dropZones, controlled = false, feedback } = config;

    // Validate items and dropZones arrays
    if (!Array.isArray(items) || items.length === 0) {
        throw new Error(`Drag-drop question "${id}" must have at least one item`);
    }

    if (!Array.isArray(dropZones) || dropZones.length === 0) {
        throw new Error(`Drag-drop question "${id}" must have at least one drop zone`);
    }

    let _container = null;

    // Items with a target zone. Items no zone accepts are distractors that
    // should stay in the bank; they don't count towards the required total.
    const targetItemIds = new Set(dropZones.flatMap(zone => zone.accepts || []));
    const requiredCount = items.filter(item => targetItemIds.has(item.id)).length;

    /**
     * A zone without maxItems defaults to holding 1 item, but must at least
     * hold every item it accepts or the question would be unwinnable.
     */
    function resolveZoneMaxItems(zone) {
        const acceptsCount = Array.isArray(zone.accepts) ? zone.accepts.length : 0;
        if (zone.maxItems) {
            if (zone.maxItems < acceptsCount) {
                logger.warn(`Drag-drop question "${id}": zone "${zone.id}" maxItems (${zone.maxItems}) is less than its ${acceptsCount} correct item(s); the question cannot be answered correctly.`);
            }
            return zone.maxItems;
        }
        return Math.max(1, acceptsCount);
    }

    const questionObj = {
        id,
        type: 'drag-drop',

        render: (container, initialResponse = null) => {
            validateContainer(container, id);
            _container = container;

            // Parse initial response as object
            const initialValue = normalizeInitialResponse(initialResponse);
            const initialPlacements = parseResponse(initialValue, 'object') || {};

            let html = `
                <div class="interaction drag-drop" data-interaction-id="${id}">
                    <div class="question-prompt">
                        <h3>${prompt}</h3>
                    </div>
                    <div class="drag-drop-container">
                        <div class="drag-items" data-droppable="true">
                            <h4>Drag these items:</h4>
            `;

            items.forEach((item, index) => {
                const isPlaced = initialPlacements[item.id] !== undefined;

                html += `
                    <div
                      class="drag-item${isPlaced ? ' hidden' : ''}"
                      draggable="true"
                      data-item-id="${item.id}"
                      data-index="${index}"
                      tabindex="0"
                      role="button"
                      aria-grabbed="false"
                      data-testid="${id}-drag-item-${item.id}"
                    >
                        ${item.content}
                    </div>
                `;
            });

            html += `
                        </div>
                        <div class="drop-zones">
                            <h4>Drop into correct zones:</h4>
            `;

            dropZones.forEach((zone) => {
                const placedItemIds = Object.keys(initialPlacements).filter(itemId => initialPlacements[itemId] === zone.id);
                const maxItems = resolveZoneMaxItems(zone);

                html += `
                    <div
                      class="drop-zone"
                      data-zone-id="${zone.id}"
                      data-accepts="${zone.accepts.join(',')}"
                      data-max-items="${maxItems}"
                      role="region"
                      aria-label="${toAttributeText(zone.label)}"
                      tabindex="0"
                      data-testid="${id}-drop-zone-${zone.id}"
                    >
                        <div class="zone-label">${zone.label}</div>
                        <div class="zone-content">`;

                // Add placed items to the zone
                placedItemIds.forEach(itemId => {
                    const item = items.find(i => i.id === itemId);
                    if (item) {
                        html += renderDroppedItemHtml(id, item);
                    }
                });

                html += `
                        </div>
                    </div>
                `;
            });

            html += `
                        </div>
                    </div>
                    ${renderInteractionControls(id, controlled)}
                    <div class="overall-feedback" id="${id}_overall_feedback" aria-live="polite"></div>
                </div>
            `;

            container.innerHTML = html;

            // Setup drag-drop interaction
            setupDragDropInteraction(container, questionObj, initialPlacements);

            // Attach event handler only in uncontrolled mode
            if (!controlled) {
                const correctPattern = JSON.stringify(dropZones.reduce((acc, zone) => {
                    zone.accepts.forEach(itemId => acc[itemId] = zone.id);
                    return acc;
                }, {}));

                container.addEventListener('click', createInteractionEventHandler(questionObj, {
                    ...config,
                    scormType: 'other',
                    correctPattern
                }));
            }

            // Add direct event listeners to remove buttons to prevent drag interference
            const handleRemoveClick = (e) => {
                if (e.target.classList.contains('remove-item')) {
                    e.stopPropagation();
                    e.preventDefault();
                    const itemId = e.target.dataset.itemId;
                    if (itemId) {
                        removeItemFromZone(container, itemId);
                    }
                }
            };

            // Listen on multiple events to ensure reliability
            container.addEventListener('click', handleRemoveClick, true);
            container.addEventListener('mousedown', handleRemoveClick, true);
            container.addEventListener('touchstart', handleRemoveClick, { capture: true, passive: false });
        },

        evaluate: (placements) => {
            if (!placements || typeof placements !== 'object') {
                return {
                    score: 0,
                    correct: false,
                    results: [],
                    response: JSON.stringify({}),
                    error: 'Invalid placements format'
                };
            }

            let correct = 0;
            let misplaced = 0;
            const results = [];

            Object.entries(placements).forEach(([itemId, zoneId]) => {
                const zone = dropZones.find(z => z.id === zoneId);
                const isCorrect = Boolean(zone && zone.accepts.includes(itemId));
                if (isCorrect) correct++;
                else misplaced++;
                results.push({ itemId, zoneId, correct: isCorrect });
            });

            // Every item with a target must be in an accepting zone, and nothing
            // (including distractors) may be placed in a wrong zone.
            return {
                score: requiredCount > 0 ? correct / requiredCount : (misplaced === 0 ? 1 : 0),
                correct: correct === requiredCount && misplaced === 0,
                results,
                response: JSON.stringify(placements)
            };
        },

        checkAnswer: () => {
            validateContainer(_container, id);

            const placements = questionObj.getResponse();
            const evaluation = questionObj.evaluate(placements);

            if (evaluation.correct) {
                const message = resolveFeedbackMessage(feedback, 'correct', 'Excellent! All items are in the correct zones.');
                displayFeedback(_container, id, message, 'correct');
            } else {
                const message = resolveFeedbackMessage(
                    feedback,
                    'incorrect',
                    `${Math.round(evaluation.score * 100)}% correct. Review your placements.`
                );
                displayFeedback(_container, id, message, 'incorrect');
            }

            // Practice only: mark each misplaced card. Controlled (assessment)
            // instances never mark cards, so per-card correctness can't leak.
            clearPlacementMarks(_container);
            if (!controlled) {
                markIncorrectPlacements(_container, id, evaluation.results);
            }

            return evaluation;
        },

        reset: () => {
            validateContainer(_container, id);

            clearPlacementMarks(_container);
            const zoneContents = _container.querySelectorAll('.drop-zone .zone-content');
            zoneContents.forEach(zone => zone.innerHTML = '');

            _container.querySelectorAll('.drag-items .drag-item').forEach(item => {
                setBankItemVisible(item, true);
                item.classList.remove('keyboard-selected');
            });

            clearFeedback(_container, id);

            // Reset internal state
            const state = _container._dragDropState;
            if (state) {
                state.placements = {};
                state.selectedForDrop = null;
            }
        },

        getResponse: () => {
            validateContainer(_container, id);

            const placements = {};
            const zones = _container.querySelectorAll('.drop-zone');

            zones.forEach(zone => {
                const droppedItems = zone.querySelectorAll('.drag-item.dropped');
                droppedItems.forEach(item => {
                    placements[item.dataset.itemId] = zone.dataset.zoneId;
                });
            });

            return placements;
        },

        setResponse: (placements) => {
            validateContainer(_container, id);

            if (!placements || typeof placements !== 'object') {
                throw new Error(`setResponse expects an object for drag-drop question "${id}"`);
            }

            // Reset to clean state
            clearPlacementMarks(_container);
            const zones = _container.querySelectorAll('.drop-zone .zone-content');
            zones.forEach(zone => zone.innerHTML = '');
            _container.querySelectorAll('.drag-items .drag-item').forEach(item => setBankItemVisible(item, true));

            const state = _container._dragDropState;
            if (state) {
                state.placements = {};
                state.selectedForDrop = null;
            }

            // Apply placements with fully interactive placed items (draggable,
            // keyboard/touch support and a remove button), exactly like a drop.
            Object.keys(placements).forEach(itemId => {
                const zoneId = placements[itemId];
                const item = _container.querySelector(`.drag-items .drag-item[data-item-id="${escapeCssSelector(itemId)}"]`);
                const zone = _container.querySelector(`.drop-zone[data-zone-id="${escapeCssSelector(zoneId)}"] .zone-content`);

                if (item && zone) {
                    const placedItem = createDroppedItem(id, item);
                    zone.appendChild(placedItem);
                    if (state) {
                        setupDragListenersForItem(placedItem, _container, state);
                        state.placements[itemId] = zoneId;
                    }
                    setBankItemVisible(item, false);
                }
            });
        },

        getCorrectAnswer: () => {
            const correctPlacements = {};
            dropZones.forEach(zone => {
                if (zone.accepts && Array.isArray(zone.accepts)) {
                    zone.accepts.forEach(itemId => {
                        correctPlacements[itemId] = zone.id;
                    });
                }
            });
            return correctPlacements;
        }
    };

    // For uncontrolled interactions, register with the central registry for lifecycle mgmt
    if (!controlled) {
        registerCoreInteraction(config, questionObj);
    }

    return questionObj;
}

/**
 * Sets up drag-drop interaction with native HTML5 drag-and-drop, touch, and keyboard support
 */
function setupDragDropInteraction(container, questionObj, initialPlacements = {}) {
    // Store state on container element
    container._dragDropState = {
        placements: { ...initialPlacements },
        draggedElement: null,
        selectedForDrop: null,
        // Touch-specific state
        touchDragElement: null,
        touchClone: null,
        touchStartX: 0,
        touchStartY: 0,
        touchOffsetX: 0,
        touchOffsetY: 0
    };

    const state = container._dragDropState;

    // Lock the drag-items area height to prevent shrinking when items are removed
    const dragItemsArea = container.querySelector('.drag-items');
    if (dragItemsArea) {
        // Use requestAnimationFrame to ensure layout is complete before measuring
        requestAnimationFrame(() => {
            const currentHeight = dragItemsArea.offsetHeight;
            dragItemsArea.style.minHeight = `${currentHeight}px`;
        });
    }

    // Prevent drag from starting when clicking remove buttons
    const preventDragOnButton = (e) => {
        if (e.target.classList.contains('remove-item')) {
            e.stopPropagation();
            // Temporarily disable draggable on the parent
            const dragItem = e.target.closest('.drag-item');
            if (dragItem) {
                dragItem.draggable = false;
                setTimeout(() => { dragItem.draggable = true; }, 100);
            }
        }
    };

    container.addEventListener('mousedown', preventDragOnButton, true);
    container.addEventListener('touchstart', preventDragOnButton, { capture: true, passive: false });

    // Setup drag-and-drop event listeners
    const dragItems = container.querySelectorAll('.drag-item');
    dragItems.forEach(item => {
        item.addEventListener('dragstart', (e) => {
            // Prevent drag if clicking on remove button
            if (e.target.classList.contains('remove-item') || e.target.closest('.remove-item')) {
                e.preventDefault();
                return;
            }
            state.draggedElement = e.currentTarget;
            e.currentTarget.setAttribute('aria-grabbed', 'true');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', e.currentTarget.dataset.itemId);
        });

        item.addEventListener('dragend', (e) => {
            e.target.setAttribute('aria-grabbed', 'false');
            state.draggedElement = null;
        });

        // Keyboard support for items
        item.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('.remove-item')) {
                e.preventDefault();
                container.querySelectorAll('.drag-item').forEach(i => i.classList.remove('keyboard-selected'));
                state.selectedForDrop = e.currentTarget;
                e.currentTarget.classList.add('keyboard-selected');
            }
        });

        // Touch support for items
        setupTouchDragForItem(item, container, state);
    });

    // Setup drop zones
    const dropZones = container.querySelectorAll('.drop-zone');
    dropZones.forEach(zone => {
        zone.addEventListener('dragover', (e) => {
            e.preventDefault();
            const zoneContent = e.currentTarget.querySelector('.zone-content');
            const maxItems = parseInt(e.currentTarget.dataset.maxItems) || 1;
            const currentItems = zoneContent ? zoneContent.querySelectorAll('.drag-item.dropped').length : 0;
            const isFull = currentItems >= maxItems;

            e.dataTransfer.dropEffect = isFull ? 'none' : 'move';
            e.currentTarget.classList.add('drag-over');
            e.currentTarget.classList.toggle('zone-full', isFull);
        });

        zone.addEventListener('dragleave', (e) => {
            e.currentTarget.classList.remove('drag-over', 'zone-full');
        });

        zone.addEventListener('drop', (e) => {
            e.preventDefault();
            e.currentTarget.classList.remove('drag-over', 'zone-full');
            if (state.draggedElement) {
                performDrop(container, state, state.draggedElement, e.currentTarget);
            }
        });

        // Keyboard support for zones
        zone.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && state.selectedForDrop && !e.target.closest('.remove-item')) {
                e.preventDefault();
                performDrop(container, state, state.selectedForDrop, e.currentTarget);
            }
        });
    });

    // Setup drag items area as a drop zone (to drag items back)
    if (dragItemsArea) {
        dragItemsArea.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            e.currentTarget.classList.add('drag-over');
        });

        dragItemsArea.addEventListener('dragleave', (e) => {
            e.currentTarget.classList.remove('drag-over');
        });

        dragItemsArea.addEventListener('drop', (e) => {
            e.preventDefault();
            e.currentTarget.classList.remove('drag-over');
            if (state.draggedElement && state.draggedElement.classList.contains('dropped')) {
                const itemId = state.draggedElement.dataset.itemId;
                removeItemFromZone(container, itemId);
            }
        });

        // Keyboard support to return items
        dragItemsArea.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && state.selectedForDrop && state.selectedForDrop.classList.contains('dropped')) {
                e.preventDefault();
                const itemId = state.selectedForDrop.dataset.itemId;
                removeItemFromZone(container, itemId);
                state.selectedForDrop = null;
            }
        });
    }
}

/**
 * Performs a drop operation, moving an item to a zone
 */
function performDrop(container, state, item, zone) {
    const itemId = item.dataset.itemId;
    const zoneId = zone.dataset.zoneId;
    const zoneContent = zone.querySelector('.zone-content');

    if (!zoneContent) {
        throw new Error('Drop zone content element not found');
    }

    // Dropping a placed card back into its own zone changes nothing. This also
    // keeps a keyboard selection (Enter on a placed card bubbles to its zone)
    // and the card's incorrect-placement mark.
    if (item.classList.contains('dropped') && zone.contains(item)) {
        state.draggedElement = null;
        return;
    }

    // Check max items limit
    const maxItems = parseInt(zone.dataset.maxItems) || 1;
    const currentItems = zoneContent.querySelectorAll('.drag-item.dropped');

    if (currentItems.length >= maxItems) {
        // Zone is full - don't allow drop
        logger.warn(`Zone "${zoneId}" is full (max: ${maxItems})`);
        return;
    }

    // If the item is already in a zone, remove it from that zone first
    if (item.classList.contains('dropped')) {
        delete state.placements[itemId];
        item.remove();
    }

    // Add new item to zone (don't clear existing items)
    const interactionId = container.querySelector('.interaction.drag-drop')?.dataset.interactionId || null;
    const placedItem = createDroppedItem(interactionId, item);
    zoneContent.appendChild(placedItem);

    // Setup drag listeners for the placed item
    setupDragListenersForItem(placedItem, container, state);

    // Update state. The bank copy is always the one hidden: for a zone-to-zone
    // move the dragged element is the removed zone copy, not the bank item.
    state.placements[itemId] = zoneId;
    const bankItem = container.querySelector(`.drag-items .drag-item[data-item-id="${escapeCssSelector(itemId)}"]`);
    if (bankItem) {
        setBankItemVisible(bankItem, false);
        bankItem.classList.remove('keyboard-selected');
    }
    state.selectedForDrop = null;
    state.draggedElement = null;
    notifyResponseChange(container);
}

/**
 * Shows or hides an item in the bank (items area). Render marks placed
 * items with the `hidden` class, drops use inline display; keep both in sync.
 */
function setBankItemVisible(item, visible) {
    item.style.display = visible ? '' : 'none';
    item.classList.toggle('hidden', !visible);
}

const INCORRECT_PLACEMENT_CLASS = 'placement-incorrect';
const PLACEMENT_MARK_SELECTOR = '.placement-mark';

/**
 * Marks each card placed in a zone that doesn't accept it, after a practice
 * Check Answer. The mark isn't color alone: a ✗ icon, a dashed border and
 * screen-reader text ("incorrect placement", part of the card's accessible
 * name). Correct and unplaced cards are left as they are.
 * @param {HTMLElement} container
 * @param {string} interactionId
 * @param {Array<{itemId: string, zoneId: string, correct: boolean}>} results - From evaluate()
 */
function markIncorrectPlacements(container, interactionId, results = []) {
    results.filter(result => !result.correct).forEach(({ itemId, zoneId }) => {
        const card = container.querySelector(
            `.drop-zone[data-zone-id="${escapeCssSelector(zoneId)}"] .drag-item.dropped[data-item-id="${escapeCssSelector(itemId)}"]`
        );
        if (!card) return;

        card.classList.add(INCORRECT_PLACEMENT_CLASS);
        card.dataset.placement = 'incorrect';

        const mark = document.createElement('span');
        mark.className = 'placement-mark';
        mark.dataset.testid = `${interactionId}-placement-incorrect-${itemId}`;

        const icon = document.createElement('span');
        icon.className = 'placement-mark-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = '✗';

        const label = document.createElement('span');
        label.className = 'sr-only';
        label.textContent = '(incorrect placement)';

        mark.append(icon, label);
        card.insertBefore(mark, card.querySelector('.remove-item'));
    });
}

/**
 * Removes the incorrect-placement mark from one card.
 * @param {HTMLElement} card
 */
function clearPlacementMark(card) {
    card.classList.remove(INCORRECT_PLACEMENT_CLASS);
    delete card.dataset.placement;
    card.querySelectorAll(PLACEMENT_MARK_SELECTOR).forEach(mark => mark.remove());
}

/**
 * Removes every incorrect-placement mark in the interaction.
 * @param {HTMLElement} container
 */
function clearPlacementMarks(container) {
    container.querySelectorAll(`.drag-item.${INCORRECT_PLACEMENT_CLASS}`).forEach(clearPlacementMark);
}

/**
 * Markup for an item placed in a zone (initial render).
 */
function renderDroppedItemHtml(interactionId, item) {
    return `
                            <div class="drag-item dropped" data-item-id="${item.id}" draggable="true" tabindex="0" role="button" aria-grabbed="false" data-testid="${interactionId}-dropped-item-${item.id}">
                                ${item.content}
                                <button type="button" class="remove-item" data-action="remove-item" data-item-id="${item.id}" aria-label="Remove ${toAttributeText(item.content)}" title="Remove this item" data-testid="${interactionId}-remove-${item.id}">×</button>
                            </div>
                        `;
}

/**
 * Creates the element for an item placed in a zone from its bank/zone source
 * element. Callers attach listeners via setupDragListenersForItem().
 */
function createDroppedItem(interactionId, sourceItem) {
    const itemId = sourceItem.dataset.itemId;
    const placedItem = sourceItem.cloneNode(true);
    // A moved card starts unmarked: its old check result no longer applies
    clearPlacementMark(placedItem);
    placedItem.classList.add('dropped');
    placedItem.classList.remove('keyboard-selected', 'hidden', 'touch-dragging');
    placedItem.style.display = '';
    placedItem.style.opacity = '';
    placedItem.draggable = true;
    placedItem.setAttribute('aria-grabbed', 'false');
    placedItem.removeAttribute('data-index');

    if (interactionId) {
        placedItem.dataset.testid = `${interactionId}-dropped-item-${itemId}`;
    }

    // Add remove button if not already present
    if (!placedItem.querySelector('.remove-item')) {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'remove-item';
        removeBtn.dataset.action = 'remove-item';
        removeBtn.dataset.itemId = itemId;
        removeBtn.setAttribute('aria-label', `Remove ${sourceItem.textContent.trim()}`);
        removeBtn.setAttribute('title', 'Remove this item');
        removeBtn.textContent = '×';
        if (interactionId) removeBtn.dataset.testid = `${interactionId}-remove-${itemId}`;
        placedItem.appendChild(removeBtn);
    }

    return placedItem;
}

/**
 * Setup drag event listeners for an item (used for items in zones)
 */
function setupDragListenersForItem(item, container, state) {
    item.addEventListener('dragstart', (e) => {
        // Prevent drag if clicking on remove button
        if (e.target.classList.contains('remove-item') || e.target.closest('.remove-item')) {
            e.preventDefault();
            return;
        }
        state.draggedElement = e.currentTarget;
        e.currentTarget.setAttribute('aria-grabbed', 'true');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', e.currentTarget.dataset.itemId);
    });

    item.addEventListener('dragend', (e) => {
        e.target.setAttribute('aria-grabbed', 'false');
        state.draggedElement = null;
    });

    item.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('.remove-item')) {
            e.preventDefault();
            container.querySelectorAll('.drag-item').forEach(i => i.classList.remove('keyboard-selected'));
            state.selectedForDrop = e.currentTarget;
            e.currentTarget.classList.add('keyboard-selected');
        }
    });

    // Touch support for items in zones
    setupTouchDragForItem(item, container, state);
}

/**
 * Sets up touch drag support for a drag item
 */
function setupTouchDragForItem(item, container, state) {
    let touchTimeout = null;
    let hasMoved = false;

    item.addEventListener('touchstart', (e) => {
        // Prevent touch drag if touching remove button
        if (e.target.classList.contains('remove-item') || e.target.closest('.remove-item')) {
            return;
        }

        const touch = e.touches[0];
        state.touchStartX = touch.clientX;
        state.touchStartY = touch.clientY;
        hasMoved = false;

        // Store the original item
        state.touchDragElement = item;

        // Calculate offset from touch point to item top-left
        const rect = item.getBoundingClientRect();
        state.touchOffsetX = touch.clientX - rect.left;
        state.touchOffsetY = touch.clientY - rect.top;

        // Start drag after a short delay to distinguish from scroll
        touchTimeout = setTimeout(() => {
            if (!hasMoved) {
                startTouchDrag(item, container, state, touch);
            }
        }, 150);
    }, { passive: false });

    item.addEventListener('touchmove', (e) => {
        if (!state.touchDragElement) return;

        const touch = e.touches[0];
        const moveX = Math.abs(touch.clientX - state.touchStartX);
        const moveY = Math.abs(touch.clientY - state.touchStartY);

        // If moved more than threshold, consider it a drag
        if (moveX > 10 || moveY > 10) {
            hasMoved = true;
            if (touchTimeout) {
                clearTimeout(touchTimeout);
                touchTimeout = null;
            }

            // Start drag if not already started
            if (!state.touchClone) {
                startTouchDrag(item, container, state, touch);
            }
        }

        // Move the clone if dragging
        if (state.touchClone) {
            e.preventDefault();
            moveTouchClone(state, touch);
            updateTouchDropTargetHighlight(container, touch);
        }
    }, { passive: false });

    item.addEventListener('touchend', (e) => {
        if (touchTimeout) {
            clearTimeout(touchTimeout);
            touchTimeout = null;
        }

        if (state.touchClone) {
            const touch = e.changedTouches[0];
            completeTouchDrop(container, state, touch);
        }

        // Reset touch state
        state.touchDragElement = null;
        hasMoved = false;
    });

    item.addEventListener('touchcancel', () => {
        if (touchTimeout) {
            clearTimeout(touchTimeout);
            touchTimeout = null;
        }
        cancelTouchDrag(container, state);
    });
}

/**
 * Starts the touch drag by creating a visual clone
 */
function startTouchDrag(item, container, state, touch) {
    // Prevent default to stop scrolling
    item.setAttribute('aria-grabbed', 'true');
    item.classList.add('touch-dragging');

    // Create a clone for visual feedback
    const clone = item.cloneNode(true);
    clone.classList.add('touch-drag-clone');
    clone.style.position = 'fixed';
    clone.style.zIndex = '10000';
    clone.style.pointerEvents = 'none';
    clone.style.width = `${item.offsetWidth}px`;
    clone.style.opacity = '0.9';
    clone.style.transform = 'scale(1.05)';
    clone.style.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.3)';

    // Position clone at touch point
    clone.style.left = `${touch.clientX - state.touchOffsetX}px`;
    clone.style.top = `${touch.clientY - state.touchOffsetY}px`;

    document.body.appendChild(clone);
    state.touchClone = clone;

    // Dim the original item
    item.style.opacity = '0.4';
}

/**
 * Moves the touch clone to follow the finger
 */
function moveTouchClone(state, touch) {
    if (state.touchClone) {
        state.touchClone.style.left = `${touch.clientX - state.touchOffsetX}px`;
        state.touchClone.style.top = `${touch.clientY - state.touchOffsetY}px`;
    }
}

/**
 * Updates drop target highlight during touch drag
 */
function updateTouchDropTargetHighlight(container, touch) {
    // Remove existing highlights
    container.querySelectorAll('.drop-zone.drag-over, .drag-items.drag-over').forEach(el => {
        el.classList.remove('drag-over', 'zone-full');
    });

    // Find element under touch point
    const elementUnder = document.elementFromPoint(touch.clientX, touch.clientY);
    if (!elementUnder) return;

    // Check if over a drop zone
    const dropZone = elementUnder.closest('.drop-zone');
    if (dropZone && container.contains(dropZone)) {
        const zoneContent = dropZone.querySelector('.zone-content');
        const maxItems = parseInt(dropZone.dataset.maxItems) || 1;
        const currentItems = zoneContent ? zoneContent.querySelectorAll('.drag-item.dropped').length : 0;
        const isFull = currentItems >= maxItems;

        dropZone.classList.add('drag-over');
        if (isFull) {
            dropZone.classList.add('zone-full');
        }
        return;
    }

    // Check if over the drag items area (for returning items)
    const dragItemsArea = elementUnder.closest('.drag-items');
    if (dragItemsArea && container.contains(dragItemsArea)) {
        dragItemsArea.classList.add('drag-over');
    }
}

/**
 * Completes the touch drop operation
 */
function completeTouchDrop(container, state, touch) {
    // Remove highlights
    container.querySelectorAll('.drop-zone.drag-over, .drag-items.drag-over').forEach(el => {
        el.classList.remove('drag-over', 'zone-full');
    });

    // Remove clone
    if (state.touchClone) {
        state.touchClone.remove();
        state.touchClone = null;
    }

    // Reset original item appearance
    if (state.touchDragElement) {
        state.touchDragElement.style.opacity = '';
        state.touchDragElement.setAttribute('aria-grabbed', 'false');
        state.touchDragElement.classList.remove('touch-dragging');
    }

    // Find element under touch point
    const elementUnder = document.elementFromPoint(touch.clientX, touch.clientY);
    if (!elementUnder || !state.touchDragElement) return;

    // Check if dropped on a drop zone
    const dropZone = elementUnder.closest('.drop-zone');
    if (dropZone && container.contains(dropZone)) {
        performDrop(container, state, state.touchDragElement, dropZone);
        return;
    }

    // Check if dropped on drag items area (returning an item)
    const dragItemsArea = elementUnder.closest('.drag-items');
    if (dragItemsArea && container.contains(dragItemsArea)) {
        if (state.touchDragElement.classList.contains('dropped')) {
            const itemId = state.touchDragElement.dataset.itemId;
            removeItemFromZone(container, itemId);
        }
    }
}

/**
 * Cancels a touch drag operation
 */
function cancelTouchDrag(container, state) {
    // Remove highlights
    container.querySelectorAll('.drop-zone.drag-over, .drag-items.drag-over').forEach(el => {
        el.classList.remove('drag-over', 'zone-full');
    });

    // Remove clone
    if (state.touchClone) {
        state.touchClone.remove();
        state.touchClone = null;
    }

    // Reset original item appearance
    if (state.touchDragElement) {
        state.touchDragElement.style.opacity = '';
        state.touchDragElement.setAttribute('aria-grabbed', 'false');
        state.touchDragElement.classList.remove('touch-dragging');
    }

    state.touchDragElement = null;
}

/**
 * Removes an item from a drop zone and returns it to the items area
 */
function removeItemFromZone(container, itemId) {
    const state = container._dragDropState;
    if (!state) return;

    // Find the dropped item in a zone
    const droppedItem = container.querySelector(`.drop-zone .drag-item[data-item-id="${escapeCssSelector(itemId)}"]`);
    if (droppedItem) {
        droppedItem.remove();
    }

    // Show the original item in the items area
    const originalItem = container.querySelector(`.drag-items .drag-item[data-item-id="${escapeCssSelector(itemId)}"]`);
    if (originalItem) {
        setBankItemVisible(originalItem, true);
    }

    // Update state
    delete state.placements[itemId];
    if (state.selectedForDrop === droppedItem) {
        state.selectedForDrop = null;
    }
    if (droppedItem) {
        notifyResponseChange(container);
    }
}
