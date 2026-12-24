/**
 * Interaction Formatters
 * Type-specific formatters for converting interaction configs to Markdown/JSON
 */

/**
 * Make text safe inside a Markdown table cell
 * @param {*} value
 * @returns {string}
 */
export function escapeTableCell(value) {
  return String(value ?? '').replace(/\s*\r?\n\s*/g, ' ').replace(/\|/g, '\\|');
}

/** Accepted answer of a numeric question. A null or empty bound is the same as none. */
export function formatCorrectRange(range) {
  const [exact, min, max] = ['exact', 'min', 'max'].map(key => (range[key] === '' ? null : range[key] ?? null));
  if (exact !== null) return exact;
  if (min !== null && max !== null) return `${min} to ${max}`;
  if (min !== null) return `${min} or more`;
  return max !== null ? `${max} or less` : '';
}

/**
 * Passing score in percent, or null when code in the slide sets it. An
 * assessment that leaves it out passes at 70, the framework default.
 */
export function getPassingScore(settings) {
  if (Object.hasOwn(settings, 'passingScore') && settings.passingScore === undefined) return null;
  return settings.passingScore ?? 70;
}

/** Blanks as a list, for both the object and the array style */
export function listBlanks(interaction) {
  const blanks = interaction.blanks || {};
  return Array.isArray(blanks)
    ? blanks
    : Object.entries(blanks).map(([key, config]) => ({ label: key, ...config }));
}

/** Whether a choice is an answer, for both `choice.correct` flags and `correctAnswer` values */
export function isCorrectChoice(interaction, choice) {
  if (choice.correct !== undefined || interaction.correctAnswer === undefined) return Boolean(choice.correct);
  return [interaction.correctAnswer].flat().includes(choice.value);
}

/**
 * Format feedback using GitHub-style alerts for better visual presentation
 * @param {Object} feedback - Feedback object with correct/incorrect messages
 * @returns {string} Formatted markdown with alerts
 */
function formatFeedbackBlock(feedback) {
  if (!feedback) return '';

  let md = '\n';
  if (typeof feedback === 'string') return `${md}> ${feedback}\n\n`;
  if (feedback.correct) {
    md += `> [!TIP] ✓ Correct\n> ${feedback.correct}\n\n`;
  }
  if (feedback.incorrect) {
    md += `> [!CAUTION] ✗ Incorrect\n> ${feedback.incorrect}\n\n`;
  }
  return md;
}

/**
 * Format a multiple-choice interaction
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {string} Formatted Markdown
 */
export function formatMultipleChoice(interaction, options = {}) {
  const { includeAnswers = false, includeFeedback = false, skipHeader = false } = options;

  let md = '';
  if (!skipHeader) {
    md += `#### ${interaction.id}\n`;
    md += '**Type:** Multiple Choice\n';
    if (interaction.weight) {
      md += `**Weight:** ${interaction.weight}\n`;
    }
  }

  md += `\n**Prompt:** ${interaction.prompt || '*No prompt*'}\n\n`;

  const choices = interaction.choices || [];
  if (choices.length > 0) {
    md += `| Choice | Text |${includeAnswers ? ' Correct |' : ''}\n`;
    md += `|--------|------|${includeAnswers ? '---------|' : ''}\n`;

    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    choices.forEach((choice, i) => {
      const letter = letters[i] || `${i + 1}`;
      const correctMark = includeAnswers && isCorrectChoice(interaction, choice) ? ' ✓ ' : '';
      md += `| ${letter} | ${escapeTableCell(choice.text || choice.value)} |${includeAnswers ? correctMark + '|' : ''}\n`;
    });
  } else {
    md += '*No choices configured*\n';
  }

  if (includeFeedback && interaction.feedback) {
    md += formatFeedbackBlock(interaction.feedback);
  }

  return md;
}

/**
 * Format a true/false interaction
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {string} Formatted Markdown
 */
export function formatTrueFalse(interaction, options = {}) {
  const { includeAnswers = false, includeFeedback = false, skipHeader = false } = options;

  let md = '';
  if (!skipHeader) {
    md += `#### ${interaction.id}\n`;
    md += '**Type:** True/False\n';
    if (interaction.weight) {
      md += `**Weight:** ${interaction.weight}\n`;
    }
  }

  md += `\n**Prompt:** ${interaction.prompt || '*No prompt*'}\n`;

  if (includeAnswers) {
    md += `\n**Correct Answer:** ${interaction.correctAnswer === true || interaction.correctAnswer === 'true' ? 'True' : 'False'}\n`;
  }

  if (includeFeedback && interaction.feedback) {
    md += formatFeedbackBlock(interaction.feedback);
  }

  return md;
}

/**
 * Format a fill-in-the-blank interaction
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {string} Formatted Markdown
 */
export function formatFillInBlank(interaction, options = {}) {
  const { includeAnswers = false, includeFeedback = false, skipHeader = false } = options;

  let md = '';
  if (!skipHeader) {
    md += `#### ${interaction.id}\n`;
    md += '**Type:** Fill-in-the-Blank\n';
    if (interaction.weight) {
      md += `**Weight:** ${interaction.weight}\n`;
    }
  }

  if (interaction.prompt) {
    md += `\n**Prompt:** ${interaction.prompt || '*No prompt*'}\n\n`;
  }
  if (interaction.template) {
    md += `\n**Template:** ${interaction.template}\n\n`;
  }

  const blanksArray = listBlanks(interaction);

  if (blanksArray.length > 0) {
    md += `| Blank | Placeholder |${includeAnswers ? ' Answer |' : ''}\n`;
    md += `|-------|-------------|${includeAnswers ? '--------|' : ''}\n`;

    blanksArray.forEach(blank => {
      const label = escapeTableCell(blank.label);
      const placeholder = escapeTableCell(blank.placeholder);
      // Handle array-style correct answers
      const correctAnswer = escapeTableCell([blank.correct ?? ''].flat().join(', '));
      const answer = includeAnswers ? ` \`${correctAnswer}\` |` : '';
      md += `| ${label} | ${placeholder} |${answer}\n`;
    });
  } else {
    md += '*No blanks configured*\n';
  }

  if (includeFeedback && interaction.feedback) {
    md += formatFeedbackBlock(interaction.feedback);
  }

  return md;
}

/**
 * Format a drag-and-drop interaction
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {string} Formatted Markdown
 */
export function formatDragDrop(interaction, options = {}) {
  const { includeAnswers = false, includeFeedback = false, skipHeader = false } = options;

  let md = '';
  if (!skipHeader) {
    md += `#### ${interaction.id}\n`;
    md += '**Type:** Drag & Drop\n';
    if (interaction.weight) {
      md += `**Weight:** ${interaction.weight}\n`;
    }
  }

  md += `\n**Prompt:** ${interaction.prompt || '*No prompt*'}\n\n`;

  const items = interaction.items || [];
  if (items.length > 0) {
    md += '**Draggable Items:**\n';
    items.forEach((item, index) => {
      md += `${index + 1}. ${item.content || item.text || item.id}\n`;
    });
  } else {
    md += '**Draggable Items:** *None configured*\n';
  }

  const dropZones = interaction.dropZones || [];
  if (dropZones.length > 0) {
    md += '\n**Drop Zones:**\n';
    md += `| Zone | ${includeAnswers ? 'Accepts | ' : ''}Max Items |\n`;
    md += `|------|${includeAnswers ? '---------|' : ''}-----------|\n`;

    dropZones.forEach(zone => {
      const accepts = includeAnswers && zone.accepts ? escapeTableCell([zone.accepts].flat().join(', ')) : '';
      const maxItems = zone.maxItems || '-';
      md += `| ${escapeTableCell(zone.label || zone.id)} |${includeAnswers ? ` ${accepts} |` : ''} ${maxItems} |\n`;
    });
  } else {
    md += '\n**Drop Zones:** *None configured*\n';
  }

  if (includeFeedback && interaction.feedback) {
    md += formatFeedbackBlock(interaction.feedback);
  }

  return md;
}

/**
 * Format a numeric input interaction
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {string} Formatted Markdown
 */
export function formatNumeric(interaction, options = {}) {
  const { includeAnswers = false, includeFeedback = false, skipHeader = false } = options;

  let md = '';
  if (!skipHeader) {
    md += `#### ${interaction.id}\n`;
    md += '**Type:** Numeric\n';
    if (interaction.weight) {
      md += `**Weight:** ${interaction.weight}\n`;
    }
  }

  md += `\n**Prompt:** ${interaction.prompt || '*No prompt*'}\n`;

  if (includeAnswers) {
    let correctValue = '';
    if (interaction.correctRange) {
      correctValue = formatCorrectRange(interaction.correctRange);
    } else if (interaction.correctAnswer !== undefined) {
      correctValue = interaction.correctAnswer;
    }

    md += `\n- **Correct Answer:** ${correctValue}\n`;
    if (interaction.tolerance !== undefined) {
      md += `- **Tolerance:** ±${interaction.tolerance}\n`;
    }
  }

  if (interaction.units) {
    md += `- **Units:** ${interaction.units}\n`;
  }

  if (includeFeedback && interaction.feedback) {
    md += formatFeedbackBlock(interaction.feedback);
  }

  return md;
}

/**
 * Format a sequencing interaction
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {string} Formatted Markdown
 */
export function formatSequencing(interaction, options = {}) {
  const { includeAnswers = false, includeFeedback = false, skipHeader = false } = options;

  let md = '';
  if (!skipHeader) {
    md += `#### ${interaction.id}\n`;
    md += '**Type:** Sequencing\n';
    if (interaction.weight) {
      md += `**Weight:** ${interaction.weight}\n`;
    }
  }

  md += `\n**Prompt:** ${interaction.prompt || '*No prompt*'}\n\n`;

  md += '**Items:**\n';
  (interaction.items || []).forEach((item, _i) => {
    const label = item.content || item.text || item.id;
    if (includeAnswers) {
      const correctOrder = (interaction.correctOrder || []).indexOf(item.id) + 1;
      md += `- ${label} ${correctOrder > 0 ? `(Correct Position: ${correctOrder})` : ''}\n`;
    } else {
      md += `- ${label}\n`;
    }
  });

  if (includeFeedback && interaction.feedback) {
    md += formatFeedbackBlock(interaction.feedback);
  }

  return md;
}

/**
 * Format a matching interaction
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {string} Formatted Markdown
 */
export function formatMatching(interaction, options = {}) {
  const { includeAnswers = false, includeFeedback = false, skipHeader = false } = options;

  let md = '';
  if (!skipHeader) {
    md += `#### ${interaction.id}\n`;
    md += '**Type:** Matching\n';
    if (interaction.weight) {
      md += `**Weight:** ${interaction.weight}\n`;
    }
  }

  md += `\n**Prompt:** ${interaction.prompt || '*No prompt*'}\n\n`;

  md += '**Pairs:**\n';
  md += `| Item | ${includeAnswers ? 'Match |' : ''}\n`;
  md += `|------|${includeAnswers ? '-------|' : ''}\n`;

  const pairs = interaction.pairs || [];
  if (pairs.length > 0) {
    pairs.forEach(pair => {
      // Use 'text' (actual property name) or fallback to 'item'/'left'
      const item = pair.text || pair.item || pair.left || pair.id || '';
      const match = includeAnswers ? (pair.match || pair.right || '') : '';
      md += `| ${escapeTableCell(item)} |${includeAnswers ? ` ${escapeTableCell(match)} |` : ''}\n`;
    });
  } else {
    md += '*No pairs configured*\n';
  }

  if (includeFeedback && interaction.feedback) {
    md += formatFeedbackBlock(interaction.feedback);
  }

  return md;
}

/**
 * Format a Likert scale interaction
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {string} Formatted Markdown
 */
export function formatLikert(interaction, options = {}) {
  const { skipHeader = false } = options;

  let md = '';
  if (!skipHeader) {
    md += `#### ${interaction.id}\n`;
    md += '**Type:** Likert Scale\n';
  }

  md += `\n**Prompt:** ${interaction.prompt || ''}\n\n`;

  if (interaction.scale) {
    md += '**Scale Options:**\n';
    (interaction.scale || []).forEach(option => {
      md += `- ${option.label || option.text || option.value}\n`;
    });
  }

  if (interaction.questions && interaction.questions.length > 0) {
    md += '\n**Questions:**\n';
    interaction.questions.forEach((q, idx) => {
      md += `${idx + 1}. ${q.text || q.prompt || q}\n`;
    });
  }

  return md;
}

/**
 * Format a hotspot interaction
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {string} Formatted Markdown
 */
export function formatHotspot(interaction, options = {}) {
  const { includeAnswers = false, includeFeedback = false, skipHeader = false } = options;

  let md = '';
  if (!skipHeader) {
    md += `#### ${interaction.id}\n`;
    md += '**Type:** Hotspot (Visual Interaction)\n';
  }

  if (interaction.prompt) {
    md += `\n**Prompt:** ${interaction.prompt}\n`;
  }

  if (interaction.image) {
    md += `\n**Image:** \`${interaction.image}\`\n`;
  }

  md += '\n**Hotspots:**\n';
  (interaction.hotspots || []).forEach((hotspot, idx) => {
    const label = hotspot.label || hotspot.id || `Hotspot ${idx + 1}`;
    const description = hotspot.description || hotspot.content || '';
    md += `- **${label}**${description ? `: ${description}` : ''}${includeAnswers && hotspot.correct ? ' ✓' : ''}\n`;
  });

  if (includeFeedback && interaction.feedback) {
    md += formatFeedbackBlock(interaction.feedback);
  }

  md += '\n*Note: This is a visual interaction - layout positions are not exported.*\n';

  return md;
}

/**
 * Format any interaction based on its type
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {string} Formatted Markdown
 */
export function formatInteraction(interaction, options = {}) {
  const type = (interaction.type || '').toLowerCase().replace(/-/g, '').replace(/_/g, '');

  switch (type) {
    case 'multiplechoice':
    case 'mcq':
      return formatMultipleChoice(interaction, options);

    case 'truefalse':
    case 'tf':
      return formatTrueFalse(interaction, options);

    case 'fillin':
    case 'fillinblank':
    case 'fillintheblank':
    case 'fillintheblanks':
    case 'blank':
      return formatFillInBlank(interaction, options);

    case 'dragdrop':
    case 'draganddrop':
    case 'dd':
      return formatDragDrop(interaction, options);

    case 'numeric':
    case 'number':
      return formatNumeric(interaction, options);

    case 'sequencing':
    case 'sequence':
    case 'ordering':
      return formatSequencing(interaction, options);

    case 'matching':
    case 'match':
      return formatMatching(interaction, options);

    case 'likert':
    case 'likertscale':
      return formatLikert(interaction, options);

    case 'hotspot':
    case 'hotspots':
      return formatHotspot(interaction, options);

    default:
      // Generic fallback
      const { skipHeader: skip = false } = options;
      let md = '';
      if (!skip) {
        md += `#### ${interaction.id}\n`;
        md += `**Type:** ${interaction.type || 'Unknown'}\n`;
      }
      if (interaction.prompt) {
        md += `\n**Prompt:** ${interaction.prompt || '*No prompt*'}\n`;
      }
      return md;
  }
}

/**
 * Convert interaction to JSON format
 * @param {Object} interaction - The interaction config
 * @param {Object} options - Formatting options
 * @returns {Object} JSON representation
 */
export function interactionToJson(interaction, options = {}) {
  const { includeAnswers = false, includeFeedback = false } = options;

  // slideId repeats the parent entry and schema describes the type, not this interaction
  const { slideId: _slideId, schema: _schema, feedback, ...result } = interaction;
  if (includeFeedback && feedback) result.feedback = feedback;
  if (includeAnswers) return result;

  const without = (list, ...keys) => list.map(entry =>
    Object.fromEntries(Object.entries(entry).filter(([key]) => !keys.includes(key))));

  for (const key of ['correctAnswer', 'correctAnswers', 'correctRange', 'correctOrder', 'correctPattern', 'tolerance']) {
    delete result[key];
  }
  if (Array.isArray(result.choices)) result.choices = without(result.choices, 'correct');
  if (Array.isArray(result.hotspots)) result.hotspots = without(result.hotspots, 'correct');
  if (Array.isArray(result.dropZones)) result.dropZones = without(result.dropZones, 'accepts');
  if (Array.isArray(result.pairs)) result.pairs = without(result.pairs, 'match', 'right');
  if (result.blanks) result.blanks = without(listBlanks(result), 'correct');

  return result;
}
