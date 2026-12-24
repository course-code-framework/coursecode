/**
 * stub-player/content-generator.js - Server-side content HTML generator
 * 
 * Handles rendering of course content directly to HTML for the content viewer.
 */

import path from 'path';
import { parseCourse, describeContent } from '../course-parser.js';
import { isCorrectChoice, listBlanks } from '../interaction-formatters.js';

/**
 * Escape HTML special characters
 */
function escapeHtml(text) {
    if (text === null || text === undefined || text === true) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Escape text taken from slide markup, where characters may already be entities
 */
function escapeMarkupText(text) {
    return escapeHtml(text).replace(/&amp;(#\d+|#x[\da-f]+|\w+);/gi, '&$1;');
}

/**
 * Render readable content blocks (see describeContent) to HTML
 */
function renderBlocks(blocks) {
    return blocks.map(renderBlock).join('\n');
}

function renderBlock(block) {
    switch (block.type) {
        case 'heading': {
            // The slide card already uses h2 and h3
            const level = Math.min(Math.max(block.level + 2, 4), 6);
            return `<h${level}>${escapeMarkupText(block.text)}</h${level}>`;
        }
        case 'code':
            return `<pre><code>${escapeMarkupText(block.text)}</code></pre>`;
        case 'quote':
            return `<blockquote class="pattern-quote">${escapeMarkupText(block.text)}</blockquote>`;
        case 'callout':
            return `<blockquote>${renderBlocks(block.blocks)}</blockquote>`;
        case 'list': {
            const tag = block.ordered ? 'ol' : 'ul';
            const items = block.items.map(item => `<li>${escapeMarkupText(item.text)}${renderBlocks(item.blocks)}</li>`);
            return `<${tag}>${items.join('')}</${tag}>`;
        }
        case 'table': {
            const rows = block.rows.map(cells => cells.map(({ text, header }) => {
                const tag = header ? 'th' : 'td';
                return `<${tag}>${escapeMarkupText(text)}</${tag}>`;
            }).join(''));
            return `<table>${rows.map(row => `<tr>${row}</tr>`).join('')}</table>`;
        }
        case 'panels':
            return block.items.map(({ title, blocks }) =>
                `<details><summary>${escapeMarkupText(title)}</summary>${renderBlocks(blocks)}</details>`).join('');
        case 'items':
            return renderItems(block);
        default:
            return `<p>${escapeMarkupText(block.text)}</p>`;
    }
}

/**
 * Render cards, steps, timelines, stats, checklists and comparisons
 */
function renderItems({ pattern, items }) {
    const tag = pattern === 'steps' ? 'ol' : 'ul';
    const rendered = items.map(item => {
        const lead = [item.label, item.title].filter(Boolean).map(text => `<strong>${escapeMarkupText(text)}</strong>`).join(' - ');
        const first = item.blocks[0]?.type === 'paragraph' ? escapeMarkupText(item.blocks[0].text) : '';
        const mark = pattern === 'checklist' ? (item.checked ? '☑ ' : '☐ ') : '';
        const rest = renderBlocks(first ? item.blocks.slice(1) : item.blocks);
        return `<li>${mark}${[lead, first].filter(Boolean).join(' - ')}${rest}</li>`;
    });
    return `<${tag} class="pattern-${pattern}">${rendered.join('')}</${tag}>`;
}

/**
 * Render course header/metadata
 */
function renderMetadata(config) {
    const meta = config.metadata || {};
    const title = meta.title || 'CourseCode';
    const desc = meta.description || '';

    let html = '<div class="content-hero">';
    html += `<h1 id="course-title">${escapeHtml(title)}</h1>`;
    if (desc) {
        html += `<p class="content-hero-description">${escapeHtml(desc)}</p>`;
    }

    const details = [];
    if (meta.version) details.push(`<span class="meta-item"><span class="meta-label">Version</span> ${escapeHtml(meta.version)}</span>`);
    if (meta.author) details.push(`<span class="meta-item"><span class="meta-label">Author</span> ${escapeHtml(meta.author)}</span>`);
    if (meta.language) details.push(`<span class="meta-item"><span class="meta-label">Language</span> ${escapeHtml(meta.language)}</span>`);

    if (details.length > 0) {
        html += `<div class="content-hero-meta">${details.join('')}</div>`;
    }
    html += '</div>';

    return html;
}

/**
 * Render course structure overview
 */
function renderStructureOverview(structure, depth = 0) {
    const items = [];

    for (const item of structure) {
        const typeClass = item.type === 'section' ? 'toc-section' :
            item.type === 'assessment' ? 'toc-assessment' : 'toc-slide';
        const typeLabel = item.type === 'section' ? 'Section' :
            item.type === 'assessment' ? 'Assessment' : 'Slide';
        const title = item.title || item.menu?.label || item.id;
        const anchor = escapeHtml(`slide-${item.id}`);

        let entry = `<li class="toc-item ${typeClass}">`;
        entry += `<a href="#${anchor}" class="toc-link">`;
        entry += `<span class="toc-type-badge">${typeLabel}</span>`;
        entry += `<span class="toc-title">${escapeHtml(title)}</span>`;

        // Add tags
        const tags = [];
        if (item.engagement?.required) tags.push('Engagement');
        if (item.navigation?.gating) tags.push('Gated');
        if (tags.length > 0) {
            entry += `<span class="toc-tags">${tags.map(t => `<span class="toc-tag">${t}</span>`).join('')}</span>`;
        }
        entry += '</a>';

        // Recurse for sections
        if (item.children && item.children.length > 0) {
            entry += '<ul class="toc-children">' + renderStructureOverview(item.children, depth + 1) + '</ul>';
        }

        entry += '</li>';
        items.push(entry);
    }

    return items.join('\n');
}

/**
 * Render the choices, items, pairs or blanks of an interaction, with their answers
 */
function renderInteractionAnswers(interaction, includeAnswers) {
    const list = (entries, ordered = false) => {
        const tag = ordered ? 'ol' : 'ul';
        const items = entries.map(({ text, answer, correct }) => {
            const isCorrect = includeAnswers && correct;
            const detail = includeAnswers && answer !== undefined && answer !== '' ? ` → <code>${escapeHtml(answer)}</code>` : '';
            return `<li class="interaction-option ${isCorrect ? 'option-correct' : ''}">${escapeHtml(text)}${detail}` +
                `${isCorrect ? ' <span class="correct-indicator">✓</span>' : ''}</li>`;
        });
        return `<${tag} class="interaction-options">${items.join('')}</${tag}>`;
    };
    const answer = value => includeAnswers
        ? `<div class="interaction-answer"><strong>Answer:</strong> <code>${escapeHtml(value)}</code></div>`
        : '';
    const label = entry => typeof entry === 'object' ? entry.text || entry.content || entry.label || entry.prompt || entry.value || entry.id : entry;
    const joined = value => [value ?? ''].flat().join(', ');

    let html = '';
    if (interaction.template) html += `<p>${escapeHtml(interaction.template)}</p>`;
    if (Array.isArray(interaction.choices)) {
        html += list(interaction.choices.map(choice => ({ text: label(choice), correct: isCorrectChoice(interaction, choice) })));
    } else if (typeof interaction.correctAnswer !== 'undefined') {
        html += answer(joined(interaction.correctAnswer));
    }
    if (Array.isArray(interaction.pairs)) {
        html += list(interaction.pairs.map(pair => ({ text: label(pair), answer: pair.match })));
    }
    if (interaction.blanks) {
        html += list(listBlanks(interaction).map(blank => ({ text: blank.label || blank.placeholder || 'Blank', answer: joined(blank.correct) })));
    }
    if (Array.isArray(interaction.items)) {
        const nameOf = id => label(interaction.items.find(item => item.id === id) ?? id);
        html += list(interaction.items.map(item => ({ text: label(item) })));
        if (Array.isArray(interaction.dropZones)) {
            html += list(interaction.dropZones.map(zone => ({ text: label(zone), answer: joined([zone.accepts ?? []].flat().map(nameOf)) })));
        }
        if (Array.isArray(interaction.correctOrder)) html += answer(interaction.correctOrder.map(nameOf).join(' → '));
    }
    if (interaction.correctRange) {
        const { exact, min, max } = interaction.correctRange;
        html += answer(exact ?? (min === undefined ? `${max} or less` : max === undefined ? `${min} or more` : `${min} to ${max}`));
    }
    if (Array.isArray(interaction.hotspots)) {
        html += list(interaction.hotspots.map(hotspot => ({ text: label(hotspot), correct: hotspot.correct })));
    }
    if (Array.isArray(interaction.scale)) html += list(interaction.scale.map(option => ({ text: label(option) })));
    if (Array.isArray(interaction.questions)) html += list(interaction.questions.map(question => ({ text: label(question) })), true);
    return html;
}

/**
 * Render an assessment's settings and questions
 */
function renderAssessment(assessment, options) {
    let html = '';
    if (assessment.settings.passingScore !== undefined) {
        html += `<p><strong>Passing score:</strong> ${escapeHtml(assessment.settings.passingScore)}%</p>`;
    }
    const groups = [
        { label: 'Questions', questions: assessment.questions },
        ...assessment.questionBanks.map(bank => ({
            label: `Question bank ${bank.id}: ${bank.selectCount} of ${bank.questions.length} used per attempt`,
            questions: bank.questions
        }))
    ].filter(group => group.questions.length > 0);
    for (const { label, questions } of groups) {
        html += '<div class="slide-interactions">';
        html += `<h3 class="section-label">${escapeHtml(label)} <span class="count-badge">${questions.length}</span></h3>`;
        html += questions.map(question => renderInteractionHtml(question, options)).join('');
        html += '</div>';
    }
    return html;
}

/**
 * Render an interaction to HTML
 */
function renderInteractionHtml(interaction, options = {}) {
    const { includeAnswers = true, includeFeedback = true } = options;

    const typeLabel = interaction.type?.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) || 'Interaction';
    const id = interaction.id || 'unknown';

    let html = '<div class="interaction-card">';
    html += '<div class="interaction-header">';
    html += `<span class="interaction-type-badge">${escapeHtml(typeLabel)}</span>`;
    html += `<span class="interaction-id"><code>${escapeHtml(id)}</code></span>`;
    html += '</div>';
    html += '<div class="interaction-body">';

    // Prompt/Question
    if (interaction.prompt) {
        html += `<div class="interaction-prompt">${escapeHtml(interaction.prompt)}</div>`;
    }

    html += renderInteractionAnswers(interaction, includeAnswers);

    // Feedback
    if (includeFeedback) {
        if (typeof interaction.feedback === 'string') {
            html += `<div class="interaction-feedback">${escapeHtml(interaction.feedback)}</div>`;
        }
        if (interaction.feedback?.correct) {
            html += `<div class="interaction-feedback feedback-correct"><span class="feedback-label">Correct:</span> ${escapeHtml(interaction.feedback.correct)}</div>`;
        }
        if (interaction.feedback?.incorrect) {
            html += `<div class="interaction-feedback feedback-incorrect"><span class="feedback-label">Incorrect:</span> ${escapeHtml(interaction.feedback.incorrect)}</div>`;
        }
    }

    html += '</div></div>';
    return html;
}

/**
 * Render a slide to HTML
 */
function renderSlide(item, parsedData, options = {}) {
    const { includeNarration = true, includeAnswers = true, includeFeedback = true } = options;
    const title = item.title || item.menu?.label || item.id;
    const typeClass = item.type === 'assessment' ? 'slide-card-assessment' : 'slide-card-standard';
    const typeLabel = item.type === 'assessment' ? 'Assessment' : 'Slide';

    let html = `<span id="slide-${escapeHtml(item.id)}"></span>`;
    html += `<article class="slide-card ${typeClass}">`;
    html += '<header class="slide-card-header">';
    html += '<div class="slide-card-title-row">';
    html += `<span class="slide-type-badge">${typeLabel}</span>`;
    html += `<h2 class="slide-card-title">${escapeHtml(title)}</h2>`;
    html += '</div>';
    html += '<div class="slide-card-meta">';
    html += `<span class="slide-meta-item"><span class="meta-label">ID</span> <code>${escapeHtml(item.id)}</code></span>`;
    if (item.component) {
        html += `<span class="slide-meta-item"><span class="meta-label">Component</span> <code>${escapeHtml(item.component)}</code></span>`;
    }
    html += '</div>';
    html += '</header>';

    html += '<div class="slide-card-body">';

    if (parsedData?.questionBanks) {
        html += renderAssessment(parsedData, { includeAnswers, includeFeedback });
    } else if (parsedData) {
        // Header content
        if (parsedData.header?.title || parsedData.header?.description) {
            html += '<div class="slide-content-header">';
            if (parsedData.header.title) {
                html += `<h3 class="slide-content-title">${escapeMarkupText(parsedData.header.title)}</h3>`;
            }
            if (parsedData.header.description) {
                html += `<p class="slide-content-description">${escapeMarkupText(parsedData.header.description)}</p>`;
            }
            html += '</div>';
        }

        // Elements
        const blocks = describeContent(parsedData.elements);
        if (blocks.length > 0) {
            html += '<div class="slide-elements">';
            html += renderBlocks(blocks);
            html += '</div>';
        }

        // Interactions
        if (parsedData.interactions && parsedData.interactions.length > 0) {
            html += '<div class="slide-interactions">';
            html += `<h3 class="section-label">Interactions <span class="count-badge">${parsedData.interactions.length}</span></h3>`;
            for (const interaction of parsedData.interactions) {
                html += renderInteractionHtml(interaction, { includeAnswers, includeFeedback });
            }
            html += '</div>';
        }

        // Narration
        if (includeNarration && parsedData.narration) {
            html += '<div class="slide-narration">';
            html += '<h3 class="section-label narration-header">Narration</h3>';
            html += '<div class="narration-section">';
            for (const [key, text] of Object.entries(parsedData.narration)) {
                if (Object.keys(parsedData.narration).length > 1 && key !== 'slide') {
                    html += `<p class="narration-key"><strong>${escapeHtml(key)}:</strong></p>`;
                }
                html += `<p>${escapeHtml(text)}</p>`;
            }
            html += '</div>';
            html += '</div>';
        }
    } else {
        html += '<p class="no-content"><em>No content available</em></p>';
    }

    html += '</div>';
    html += '<footer class="slide-card-footer"><a href="#course-structure" class="back-to-toc">↑ Back to Course Structure</a></footer>';
    html += '</article>';
    return html;
}

/**
 * Find the parsed file behind a structure item, whose id may differ from its file name
 */
function findParsedSlide(item, slides) {
    const file = (item.component || '').replace(/^@slides\//, '').replace(/\.js$/, '');
    return slides[path.posix.normalize(file)] || slides[item.id] || null;
}

/**
 * Render a section to HTML
 */
function renderSection(section, slides, options) {
    const title = section.title || section.menu?.label || section.id;
    let html = `<span id="slide-${escapeHtml(section.id)}"></span>`;
    html += '<div class="section-container">';
    html += '<div class="section-header">';
    html += '<span class="section-icon">📂</span>';
    html += `<h2 class="section-title">${escapeHtml(title)}</h2>`;
    html += '</div>';
    html += '<div class="section-slides">';

    if (section.children) {
        for (const child of section.children) {
            if (child.type === 'slide' || child.type === 'assessment') {
                const parsedData = findParsedSlide(child, slides);
                html += renderSlide(child, parsedData, options);
            } else if (child.type === 'section') {
                html += renderSection(child, slides, options);
            }
        }
    }

    html += '</div></div>';
    return html;
}

/**
 * Generate course content HTML (server-side rendering)
 * Used by preview-server to embed content directly in stub player
 * @param {Object} options - { coursePath, includeNarration }
 * @returns {Promise<string|null>} HTML content or null on error
 */
export async function generateContentHtml(options = {}) {
    const {
        coursePath = './course',
        includeNarration = true
    } = options;

    try {
        const courseData = await parseCourse(coursePath);
        const { config, assessments } = courseData;
        const slides = {
            ...courseData.slides,
            ...Object.fromEntries(assessments.map(assessment => [assessment.slideId, assessment]))
        };
        const structure = config.structure || [];

        const renderOptions = {
            includeNarration,
            includeAnswers: true,
            includeFeedback: true
        };

        let html = '<div class="course-content">';

        // Metadata
        html += renderMetadata(config);
        html += '<hr>';

        // Structure overview
        html += '<nav class="toc-section">';
        html += '<h2 id="course-structure" class="toc-heading">Course Structure</h2>';
        html += '<ul class="toc-list">';
        html += renderStructureOverview(structure);
        html += '</ul>';
        html += '</nav>';

        // Process each item
        for (const item of structure) {
            if (item.type === 'slide') {
                const parsedData = findParsedSlide(item, slides);
                html += renderSlide(item, parsedData, renderOptions);
            } else if (item.type === 'assessment') {
                const parsedData = findParsedSlide(item, slides);
                html += renderSlide(item, parsedData, renderOptions);
            } else if (item.type === 'section') {
                html += renderSection(item, slides, renderOptions);
            }
        }

        html += '</div>';
        return html;

    } catch (error) {
        console.error('Failed to generate content HTML:', error.message);
        return null;
    }
}
