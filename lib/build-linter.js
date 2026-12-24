/**
 * Course Linter - Node.js version
 * 
 * Validates course configuration and structure at build time.
 * Uses shared validation rules from validation-rules.js.
 * 
 * Used by:
 * - `coursecode lint` CLI command
 * - CourseCode Studio for server-side validation
 */

import fs from 'fs';
import path from 'path';
import { parseSlideSource, extractAssessment, parseModule, readAssessmentQuestions } from './course-parser.js';
import {
  extractExports,
  getAllIcons,
  getCustomIcons,
  getEngagementTrackingMap,
  getRegisteredComponentTypes
} from './schema-extractor.js';
import { getValidCssClasses, lintCssSelectors } from './css-index.js';
import {
  parseSlideNarration,
  loadNarrationCache,
  narrationCacheKey,
  classifyNarrationFreshness
} from '../framework/scripts/narration-parser.js';
import { fileURLToPath, pathToFileURL } from 'url';
import { usesHashDerivedIdentifier } from './manifest/xml-utils.js';
import { classifyLogoPath } from '../framework/js/utilities/brand-logo.js';
import { detectExternalVideo } from '../framework/js/utilities/media-utils.js';
import {
  flattenStructure,
  registerInteractionId,
  validateGlobalConfig,
  validateAssessmentConfig,
  validateEngagement,
  validateRequirementConfig,
  validateGatingConditions,
  UNKNOWN_VALUE,
  formatLintResults
} from './validation-rules.js';

// Re-export shared rules for external use
export {
  flattenStructure,
  validateAssessmentConfig,
  validateQuestionConfig,
  formatLintResults
} from './validation-rules.js';

// Dynamic class patterns that are valid even if not in stylesheets
const DYNAMIC_CLASS_PREFIXES = ['js-', 'is-', 'animate-', 'delay-', 'icon-'];
const DYNAMIC_CLASSES = new Set([
  'active', 'open', 'closed', 'hidden', 'visible', 'disabled', 'loading',
  'collapsed', 'expanded', 'selected', 'checked', 'focused', 'hover',
  'entering', 'leaving', 'mounted',
  // JS-functional selectors — queried by JS components, no CSS rules needed
  'dropdown-text', 'tabs',
  // Component-internal classes — styled via [data-component] selectors in individual component CSS files
  'intro-card', 'card-icon',
  // Interaction-internal classes — used by interaction JS for DOM structure
  'drag-drop', 'matching-items', 'matching-targets', 'image-container', 'hotspot-feedback',
  // Slide-specific JS selectors — queried by slide scripts for event binding
  'resources', 'complete-remedial-btn',
]);

/**
 * Lint a course configuration and slide files.
 * 
 * @param {object} courseConfig - The course configuration object
 * @param {string} coursePath - Path to the course directory containing slides/
 * @returns {{ errors: string[], warnings: string[] }} Validation results
 */
export async function lintCourse(courseConfig, coursePath) {
  const errors = [];
  const warnings = [];
  const interactionIdRegistry = new Map();

  // Validate config structure
  if (!courseConfig || !courseConfig.structure) {
    errors.push('FATAL: courseConfig.structure is required');
    return { errors, warnings };
  }

  // Flatten structure to get all slides
  const slides = flattenStructure(courseConfig.structure);

  // Collect slide files on disk
  const slidesDir = path.join(coursePath, 'slides');
  const slideFilesOnDisk = new Set();

  if (fs.existsSync(slidesDir)) {
    const files = fs.readdirSync(slidesDir).filter(f => f.endsWith('.js'));
    files.forEach(f => slideFilesOnDisk.add(`@slides/${f}`));
  }

  // Global config validation (uses shared rules)
  const { warnings: globalWarnings, objectiveIds } = validateGlobalConfig(
    courseConfig,
    slides,
    slideFilesOnDisk
  );
  warnings.push(...globalWarnings);
  validateMenuIcons(courseConfig, coursePath, warnings);
  validateCourseIdentifier(courseConfig, warnings);
  validateBrandingLogo(courseConfig, coursePath, errors, warnings);

  // Build valid CSS class index once for all slides
  const validCssIndex = getValidCssClasses();

  // Lint framework CSS selectors for global pollution
  const cssLint = lintCssSelectors();
  warnings.push(...cssLint.warnings);

  // Lint framework JS for banned logging/error patterns
  const jsLint = lintFrameworkJs();
  warnings.push(...jsLint.warnings);

  // Validate each slide
  for (const slide of slides) {
    await validateSlide(slide, coursePath, objectiveIds, errors, warnings, interactionIdRegistry, validCssIndex);
  }

  // Narration freshness check (opt-out via courseConfig.lint.narrationFreshness === false)
  const narrationFreshnessEnabled = courseConfig.lint?.narrationFreshness !== false;
  if (narrationFreshnessEnabled) {
    checkNarrationFreshness(slides, coursePath, warnings);
  }

  return { errors, warnings };
}

/**
 * Warn when LMS package identifiers are not stable/readable:
 * - an explicit metadata.identifier that cmi5 would reject (not an absolute IRI)
 * - no identifier and a title with nothing ASCII to build an ID from (hash-derived)
 */
export function validateCourseIdentifier(courseConfig, warnings) {
  const metadata = courseConfig?.metadata || {};
  const identifier = metadata.identifier;

  if (identifier !== undefined && identifier !== null && identifier !== '') {
    let isAbsoluteIri = false;
    try {
      new URL(String(identifier));
      isAbsoluteIri = true;
    } catch {
      isAbsoluteIri = false;
    }
    if (!isAbsoluteIri) {
      warnings.push(`metadata.identifier "${identifier}" is not an absolute IRI (e.g. "urn:acme:safety-101"). cmi5 builds will fail; use a URN or URL.`);
    }
    return;
  }

  if (usesHashDerivedIdentifier({ title: metadata.title })) {
    warnings.push(
      `metadata.title "${metadata.title}" has no ASCII letters or digits, so the LMS course identifier is a hash of the title ` +
      'and will change if the title changes. Set metadata.identifier (e.g. "urn:acme:safety-101") for a stable ID.'
    );
  }
}

/**
 * Validates a single slide's configuration using source parsing.
 */
async function validateSlide(slide, coursePath, objectiveIds, errors, warnings, interactionIdRegistry, validCssIndex) {
  // Use shared engagement validation
  if (!validateEngagement(slide, errors, warnings)) {
    return;
  }

  const engagement = slide.engagement;
  const isAssessment = slide.type === 'assessment';

  // Resolve slide file path
  const slideFileName = slide.component.replace('@slides/', '');
  const slideFilePath = path.join(coursePath, 'slides', slideFileName);

  if (!fs.existsSync(slideFilePath)) {
    errors.push(`Slide "${slide.id}" references non-existent file: ${slide.component}`);
    return;
  }

  // Convention: slide ID should match component filename (minus @slides/ and .js)
  const expectedId = slideFileName.replace('.js', '');
  if (slide.id !== expectedId) {
    warnings.push(`Slide "${slide.id}" has component "${slide.component}" — slide ID should match filename. Expected id="${expectedId}".`);
  }

  // Read and parse slide source
  const source = fs.readFileSync(slideFilePath, 'utf-8');

  // Validate gating conditions if present
  if (slide.navigation?.gating) {
    validateGatingConditions(slide.id, slide.navigation.gating, objectiveIds, errors);
  }

  if (isAssessment) {
    // Parse assessment source using unified parser
    const assessmentData = extractAssessment(source, slide.id);

    if (assessmentData) {
      // Validate assessment ID matches slide ID
      if (assessmentData.id && assessmentData.id !== slide.id) {
        errors.push(`Assessment ID mismatch: course-config.js declares slide id="${slide.id}" but ${slide.component} exports config.id="${assessmentData.id}". These must match for proper SCORM tracking.`);
      }

      // Build config for validation
      // Questions that are only known at runtime can't be checked. When the
      // slide has a list it never visibly passes on, code may still change it.
      const written = readAssessmentQuestions(source);
      const hasList = assessmentData.questions.length > 0 || assessmentData.questionBanks.length > 0;
      const isUnknown = name => (written ? written[name] === UNKNOWN_VALUE : hasList);

      const settings = { ...assessmentData.settings };
      if (!settings.remedialSlideIds && source.includes('remedialSlideIds')) {
        // Set from code the parser can't evaluate, so the pairing can't be checked
        delete settings.attemptsBeforeRemedial;
      }

      const configForValidation = {
        id: assessmentData.id,
        title: assessmentData.title,
        assessmentObjective: extractExports(slideFilePath).config?.assessmentObjective,
        settings,
        questions: written?.questions,
        questionBanks: written?.questionBanks,
        _hasRuntimeQuestions: isUnknown('questions'),
        _hasRuntimeQuestionBanks: isUnknown('questionBanks')
      };

      // Use shared assessment validation
      validateAssessmentConfig(configForValidation, slide.id, objectiveIds, errors, warnings, interactionIdRegistry);
    } else if (!parseModule(source)) {
      errors.push(`Assessment "${slide.id}" (${slide.component}) has a syntax error and can't be read. Run ESLint on the file to find the line.`);
    } else {
      errors.push(`Slide "${slide.id}" is marked as type='assessment' but does not export a 'config' object.`);
    }
    return;
  }

  // Parse slide content using unified parser
  const slideData = parseSlideSource(source, slide.id);

  // Schema-driven: get tracking map and registered component types
  const engagementTrackingMap = getEngagementTrackingMap();
  const registeredComponentTypes = new Set(getRegisteredComponentTypes());

  // Validate unknown data-component types
  // Sub-components are handled by their parent component (e.g. modal-trigger → modal)
  const SUB_COMPONENT_TYPES = new Set(['modal-trigger']);
  for (const el of slideData.elements || []) {
    const componentType = el.attributes?.['data-component'];
    if (componentType && !registeredComponentTypes.has(componentType) && !SUB_COMPONENT_TYPES.has(componentType)) {
      warnings.push(`Slide "${slide.id}" uses unknown component type: "${componentType}". No schema found.`);
    }
  }

  // Non-assessment slide validation
  if (engagement.required && engagement.requirements) {
    for (const req of engagement.requirements) {
      // Config-only validation (shared rules, schema-driven)
      validateRequirementConfig(slide.id, req, errors, warnings, engagementTrackingMap);

      // Content validation — auto-checks component-linked requirements
      validateRequirementContent(slide.id, req, slideData, engagementTrackingMap, errors);
    }
  }

  // Register interaction IDs from parsed source
  for (const interaction of slideData.interactions || []) {
    if (interaction.id) {
      registerInteractionId(interaction.id, slide.id, 'DOM Interaction', interactionIdRegistry, errors);
    }
    validateInteractionSchema(slide.id, interaction, errors);
    validateInteractionAssetReferences(slide.id, interaction, coursePath, errors);
  }

  validateDirectAssetReferences(slide.id, slideData.elements || [], coursePath, errors);

  // Static CSS class validation — checks class attributes in source template
  validateCssClassesStatic(slide.id, source, validCssIndex, warnings);

  // Button variant validation — btn must always have a color variant
  validateButtonVariants(slide.id, source, warnings);

  // Checkbox option markup — the styled box is a span.checkbox-custom after the input
  validateCheckboxOptionMarkup(slide.id, source, warnings);
}

/**
 * Validate branding.logo with the same rules the runtime header uses
 * (framework/js/utilities/brand-logo.js): unsafe paths and missing local files
 * are errors; remote https logos are a warning because they are not packaged.
 */
export function validateBrandingLogo(courseConfig, coursePath, errors, warnings) {
  const logoValue = courseConfig?.branding?.logo;
  const logo = classifyLogoPath(logoValue);

  if (logo.kind === 'unsafe') {
    errors.push(logo.reason);
    return;
  }
  if (logo.kind === 'remote') {
    warnings.push(`branding.logo "${logoValue}" is a remote URL. It is not included in LMS packages and will not show offline or where the LMS blocks external images; consider copying it into course/assets/.`);
    return;
  }
  if (logo.kind !== 'local') return;

  const assetsDir = path.resolve(coursePath, 'assets');
  const filePath = path.resolve(assetsDir, ...logo.assetPath.split('/'));
  if (!filePath.startsWith(assetsDir + path.sep)) {
    errors.push(`branding.logo "${logoValue}" must point to a file inside course/assets/.`);
    return;
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    errors.push(`branding.logo "${logoValue}": local course asset not found: course/assets/${logo.assetPath}`);
  }
}

function classTokens(attributes) {
  const match = attributes.match(/(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  if (!match) return [];
  return (match[1] ?? match[2]).split(/\s+/).filter(Boolean);
}

/**
 * Return the inner source of the element whose opening tag ends at `bodyStart`,
 * honouring nested elements with the same tag name. Null when unclosed.
 */
function elementBody(source, tagName, bodyStart) {
  const tagRegex = new RegExp(`<(/?)${tagName}\\b[^>]*>`, 'gi');
  tagRegex.lastIndex = bodyStart;
  let depth = 1;
  let match;
  while ((match = tagRegex.exec(source)) !== null) {
    if (!match[1] && match[0].endsWith('/>')) continue;
    depth += match[1] ? -1 : 1;
    if (depth === 0) return source.slice(bodyStart, match.index);
  }
  return null;
}

/**
 * Checkbox options are styled through `input[type="checkbox"]:checked ~ .checkbox-custom`,
 * so a `.checkbox-option` element (label, div, ...) that contains a checkbox input
 * needs a `<span class="checkbox-custom">` after that input. Without it the option
 * has no visible box and no visible checked or focus state.
 */
export function validateCheckboxOptionMarkup(slideId, source, warnings) {
  const openTagRegex = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;
  let missing = 0;
  let misplaced = 0;
  let match;

  while ((match = openTagRegex.exec(source)) !== null) {
    if (!classTokens(match[2]).includes('checkbox-option')) continue;
    const body = elementBody(source, match[1], match.index + match[0].length);
    if (body === null) continue;

    const inputMatch = /<input\b[^>]*\btype\s*=\s*["']?checkbox\b[^>]*>/i.exec(body);
    if (!inputMatch) continue; // Input generated at runtime or not a checkbox option

    const inputEnd = inputMatch.index + inputMatch[0].length;
    const spanRegex = /<span\b([^>]*)>/gi;
    let isValid = false;
    let found = false;
    let spanMatch;
    while ((spanMatch = spanRegex.exec(body)) !== null) {
      if (!classTokens(spanMatch[1]).includes('checkbox-custom')) continue;
      found = true;
      if (spanMatch.index >= inputEnd && isSiblingGap(body.slice(inputEnd, spanMatch.index))) {
        isValid = true;
        break;
      }
    }

    if (isValid) continue;
    if (found) misplaced++;
    else missing++;
  }

  if (missing > 0) {
    const suffix = missing > 1 ? ` (${missing} options)` : '';
    warnings.push(
      `Slide "${slideId}": checkbox option is missing <span class="checkbox-custom"></span> after its <input type="checkbox">${suffix}. ` +
      'Without it the option shows no checkbox and no checked or focus state.'
    );
  }
  if (misplaced > 0) {
    const suffix = misplaced > 1 ? ` (${misplaced} options)` : '';
    warnings.push(
      `Slide "${slideId}": <span class="checkbox-custom"> must be a sibling that comes after the <input type="checkbox"> in a checkbox option${suffix}. ` +
      'The checked and focus styles use a following-sibling selector (input:checked ~ .checkbox-custom).'
    );
  }
}

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'
]);

/**
 * True when the markup between two elements closes everything it opens and
 * never closes an ancestor, so the two elements are siblings.
 */
function isSiblingGap(markup) {
  const tagRegex = /<(\/?)([a-z][a-z0-9-]*)\b[^>]*>/gi;
  let depth = 0;
  let match;
  while ((match = tagRegex.exec(markup)) !== null) {
    const name = match[2].toLowerCase();
    if (match[1]) {
      depth--;
      if (depth < 0) return false;
    } else if (!VOID_ELEMENTS.has(name) && !match[0].endsWith('/>')) {
      depth++;
    }
  }
  return depth === 0;
}

/**
 * Schema-driven content validation for component-linked requirement types.
 * Uses the engagement tracking map to find which component a requirement expects.
 */
function validateRequirementContent(slideId, requirement, slideData, engagementTrackingMap, errors) {
  if (requirement.type === 'slideVideoComplete') {
    const videos = (slideData.elements || []).filter(el => el.attributes?.['data-component'] === 'video-player');
    if (videos.length === 0) {
      errors.push(`Slide "${slideId}" has 'slideVideoComplete' requirement but no video-player component found in source. Add data-component="video-player" or remove this requirement.`);
    } else if (videos.every(video => detectExternalVideo(String(video.attributes['data-video-src'] ?? '')))) {
      errors.push(`Slide "${slideId}" has 'slideVideoComplete' requirement but only YouTube or Vimeo videos, whose playback can't be tracked. Use a video file or another requirement.`);
    }
    return;
  }

  const componentType = engagementTrackingMap[requirement.type];
  if (!componentType) return; // Not a component-linked requirement

  const elements = slideData.elements || [];
  const hasComponent = elements.some(el => el.attributes?.['data-component'] === componentType);

  if (!hasComponent) {
    errors.push(`Slide "${slideId}" has '${requirement.type}' requirement but no ${componentType} component found in source. Add data-component="${componentType}" or remove this requirement.`);
  }
}

function schemaTypeMatches(value, expectedType) {
  if (Array.isArray(expectedType)) {
    return expectedType.some(type => schemaTypeMatches(value, type));
  }
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === expectedType;
}

function validateSchemaValue(reference, value, definition, errors, enforceRequiredChildren = true) {
  if (!definition || value === undefined) return;

  if (definition.type && !schemaTypeMatches(value, definition.type)) {
    const actualType = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
    const expectedType = Array.isArray(definition.type) ? definition.type.join(' or ') : definition.type;
    errors.push(`${reference} must be ${expectedType}, got ${actualType}.`);
    return;
  }

  if (definition.enum && !definition.enum.includes(value)) {
    errors.push(`${reference} must be one of: ${definition.enum.join(', ')}.`);
  }

  if (Array.isArray(value)) {
    if (definition.minItems != null && value.length < definition.minItems) {
      errors.push(`${reference} must contain at least ${definition.minItems} item(s).`);
    }
    if (definition.itemSchema) {
      value.forEach((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return;
        for (const [key, childDefinition] of Object.entries(definition.itemSchema)) {
          if (childDefinition.required && !Object.hasOwn(item, key)) {
            errors.push(`${reference}[${index}] is missing required property "${key}".`);
            continue;
          }
          validateSchemaValue(`${reference}[${index}].${key}`, item[key], childDefinition, errors);
        }
      });
    }
  }

  if (definition.type === 'object' && definition.valueSchema) {
    for (const [key, childDefinition] of Object.entries(definition.valueSchema)) {
      if (enforceRequiredChildren && childDefinition.required && !Object.hasOwn(value, key)) {
        errors.push(`${reference} is missing required property "${key}".`);
        continue;
      }
      validateSchemaValue(`${reference}.${key}`, value[key], childDefinition, errors);
    }
  }

  if (definition.type === 'object' && definition.mapValueSchema) {
    for (const [key, childValue] of Object.entries(value)) {
      validateSchemaValue(`${reference}.${key}`, childValue, definition.mapValueSchema, errors);
    }
  }
}

/**
 * Validate statically parsed interaction values against the registered schema.
 * Top-level missing values are skipped because they may be supplied by a runtime
 * variable that the lightweight source parser cannot resolve. Known literal
 * values, nested objects, and array items are validated fully.
 */
export function validateInteractionSchema(slideId, interaction, errors) {
  const properties = interaction?.schema?.properties;
  if (!properties) return;

  for (const [key, definition] of Object.entries(properties)) {
    if (!Object.hasOwn(interaction, key)) continue;
    validateSchemaValue(`Slide "${slideId}" interaction "${interaction.id}" property "${key}"`, interaction[key], definition, errors);
  }
}

const DIRECT_ASSET_ATTRIBUTES = new Set([
  'src', 'href', 'poster', 'data-src', 'data-audio-src', 'data-video-src',
  'data-video-poster', 'data-video-captions', 'data-lightbox-src',
  'data-lightbox-thumbnail', 'data-md-src'
]);
const NATIVE_ASSET_ATTRIBUTES = new Set(['src', 'href', 'poster']);

function isExternalAssetReference(reference) {
  return /^(?:data:|blob:|https?:|mailto:|tel:|#|\/\/|@)/i.test(reference);
}

function assetPathForReference(reference, coursePath, directHtml) {
  if (typeof reference !== 'string' || !reference || reference.includes('${')) return null;
  if (isExternalAssetReference(reference)) return null;

  const clean = reference.split('#', 1)[0].split('?', 1)[0].replace(/\\/g, '/');
  const withoutDot = clean.replace(/^\.\//, '');

  if (directHtml && withoutDot.startsWith('assets/')) {
    return {
      error: `Direct HTML asset path "${reference}" will not exist in LMS packages. Use "course/${withoutDot}".`
    };
  }

  let relativePath = null;
  if (withoutDot.startsWith('course/assets/')) {
    relativePath = withoutDot.slice('course/assets/'.length);
  } else if (!directHtml && withoutDot.startsWith('assets/')) {
    relativePath = withoutDot.slice('assets/'.length);
  } else if (!directHtml && !withoutDot.startsWith('/') && !withoutDot.startsWith('../')) {
    relativePath = withoutDot;
  }

  if (!relativePath) return null;
  let filePath = path.join(coursePath, 'assets', relativePath);
  if (!fs.existsSync(filePath)) {
    try {
      filePath = path.join(coursePath, 'assets', decodeURIComponent(relativePath));
    } catch { /* a literal % in the file name */ }
  }
  return { filePath, relativePath };
}

function validateAssetReference(slideId, reference, coursePath, directHtml, errors) {
  const resolved = assetPathForReference(reference, coursePath, directHtml);
  if (!resolved) return;
  if (resolved.error) {
    errors.push(`Slide "${slideId}": ${resolved.error}`);
    return;
  }
  if (!fs.existsSync(resolved.filePath)) {
    errors.push(`Slide "${slideId}": local course asset not found: course/assets/${resolved.relativePath}`);
  }
}

export function validateDirectAssetReferences(slideId, elements, coursePath, errors) {
  for (const element of elements || []) {
    for (const [attribute, value] of Object.entries(element.attributes || {})) {
      if (!DIRECT_ASSET_ATTRIBUTES.has(attribute)) continue;
      const componentOwnsHref = attribute === 'href' && element.attributes?.['data-component'] === 'lightbox';
      validateAssetReference(
        slideId,
        value,
        coursePath,
        NATIVE_ASSET_ATTRIBUTES.has(attribute) && !componentOwnsHref,
        errors
      );
    }
  }
}

export function validateInteractionAssetReferences(slideId, interaction, coursePath, errors) {
  const visit = (value, key = '') => {
    if (!value || typeof value !== 'object') return;
    for (const [childKey, childValue] of Object.entries(value)) {
      if (childKey === 'schema') continue;
      if (childKey === 'src' && typeof childValue === 'string') {
        validateAssetReference(slideId, childValue, coursePath, false, errors);
      } else if (childValue && typeof childValue === 'object') {
        visit(childValue, childKey || key);
      }
    }
  };
  visit(interaction);
}

function isEmojiIcon(value) {
  return /^[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1FA00}-\u{1FAFF}]/u.test(value);
}

export function validateMenuIcons(courseConfig, coursePath, warnings) {
  const validIcons = new Set([...Object.keys(getAllIcons()), ...Object.keys(getCustomIcons(path.join(coursePath, 'icons.js')))]);
  const inspectIcon = (icon, owner) => {
    if (typeof icon !== 'string' || !icon || validIcons.has(icon) || isEmojiIcon(icon)) return;
    warnings.push(`Unknown menu icon "${icon}" on ${owner}. Add it to course/icons.js or use a registered icon.`);
  };

  const walk = items => {
    for (const item of items || []) {
      inspectIcon(item.menu?.icon, `${item.type || 'item'} "${item.id || item.title || 'unknown'}"`);
      if (item.children) walk(item.children);
    }
  };
  walk(courseConfig.structure);
  inspectIcon(courseConfig.navigation?.documentGallery?.icon, 'navigation.documentGallery');
}

// Template expressions may contain quotes, spaces, and one level of nested braces
const TEMPLATE_EXPRESSION = /\$\{(?:[^{}]|\{[^{}]*\})*\}/;
const CLASS_ATTRIBUTE = new RegExp(`class="((?:${TEMPLATE_EXPRESSION.source}|[^"$]|\\$(?!\\{))+)"`, 'g');

/**
 * Static CSS class validation — extracts class="..." values from slide source
 * and checks them against the valid CSS class index built from PostCSS.
 */
function validateCssClassesStatic(slideId, source, validCssIndex, warnings) {
  const validSet = new Set(validCssIndex.classes);
  const undefinedClasses = new Map(); // className -> count

  // Extract all class="..." attributes from HTML template strings
  for (const match of source.matchAll(CLASS_ATTRIBUTE)) {
    const classNames = match[1]
      .replace(new RegExp(TEMPLATE_EXPRESSION, 'g'), '${}')
      .split(/\s+/).filter(Boolean);
    for (const cls of classNames) {
      // Skip template expressions like ${...}
      if (cls.includes('${}')) continue;
      if (validSet.has(cls)) continue;
      if (DYNAMIC_CLASSES.has(cls)) continue;
      if (DYNAMIC_CLASS_PREFIXES.some(p => cls.startsWith(p))) continue;
      undefinedClasses.set(cls, (undefinedClasses.get(cls) || 0) + 1);
    }
  }

  for (const [cls, count] of undefinedClasses) {
    const suffix = count > 1 ? ` (used ${count} times)` : '';
    warnings.push(`Slide "${slideId}": CSS class "${cls}" is not defined in any stylesheet${suffix}. This may be a hallucinated or outdated class name.`);
  }
}

/** Color variant classes that satisfy the btn variant requirement */
export const BTN_COLOR_VARIANTS = new Set([
  'btn-primary', 'btn-secondary', 'btn-success', 'btn-info',
  'btn-warning', 'btn-danger', 'btn-reset', 'btn-gradient', 'btn-hint',
  'btn-outline-primary', 'btn-outline-secondary',
]);

/**
 * Validates that .btn always appears alongside a color variant class.
 * Size modifiers (btn-sm, btn-lg) and functional aliases (btn-submit, btn-check, btn-nav)
 * do NOT satisfy this requirement — a color variant is always needed.
 */
export function validateButtonVariants(slideId, source, warnings) {
  const classAttrRegex = /class="([^"]+)"/g;
  let match;
  while ((match = classAttrRegex.exec(source)) !== null) {
    const classNames = match[1].split(/\s+/).filter(Boolean);
    // Skip template expressions
    if (classNames.some(c => c.includes('${') || c.includes('}'))) continue;

    const hasBtn = classNames.includes('btn');
    if (!hasBtn) continue;

    const hasColorVariant = classNames.some(c => BTN_COLOR_VARIANTS.has(c));
    if (!hasColorVariant) {
      warnings.push(
        `Slide "${slideId}": Button has "btn" class without a color variant. ` +
        'Add a variant like btn-primary, btn-secondary, btn-success, etc.'
      );
    }
  }
}

/**
 * CLI entry point for linting a course.
 * @param {object} options - CLI options
 */
export async function lint(options = {}) {
  const coursePath = options.coursePath || './course';
  const configPath = path.join(coursePath, 'course-config.js');

  console.log('\n🔍 Linting course...\n');

  if (!fs.existsSync(configPath)) {
    console.error(`❌ Course config not found: ${configPath}`);
    console.error('   Run this command from a course project root.');
    process.exit(1);
  }

  try {
    // Dynamic import of course config
    const configUrl = pathToFileURL(path.resolve(configPath)).href;
    const configModule = await import(configUrl);
    const courseConfig = configModule.default || configModule.courseConfig;

    if (!courseConfig) {
      console.error('❌ Course config does not export default or courseConfig');
      process.exit(1);
    }

    const { errors, warnings } = await lintCourse(courseConfig, coursePath);

    console.log(formatLintResults({ errors, warnings }));

    if (errors.length > 0) {
      process.exit(1);
    }

  } catch (error) {
    console.error(`❌ Failed to lint course: ${error.message}`);
    if (options.verbose) {
      console.error(error.stack);
    }
    process.exit(1);
  }
}

// === Framework JS Lint Rules ===

/**
 * Banned patterns in framework JS source files.
 * Each rule has a regex, a message, and optional file-level exemptions.
 */
const BANNED_JS_PATTERNS = [
  {
    id: 'manual-error-emission',
    pattern: /eventBus\.emit\(['"][a-z]+:error['"]/,
    message: 'Manual error event emission. Use logger.error(msg, ctx) instead — it auto-emits to eventBus.',
    exempt: [],
  },
  {
    id: 'framework-error-import',
    pattern: /import.*framework-error/,
    message: 'Importing deleted module. Use logger.fatal() instead of frameworkError().',
    exempt: [],
  },
  {
    id: 'framework-error-call',
    pattern: /frameworkError\s*\(/,
    message: 'frameworkError() is removed. Use logger.fatal(msg, ctx) instead.',
    exempt: [],
  },
  {
    id: 'direct-console-usage',
    pattern: /\bconsole\.(log|warn|error|info|debug)\s*\(/,
    message: 'Direct console usage. Use logger.debug/info/warn/error instead.',
    exempt: ['logger.js', 'icons.js'],  // logger.js IS the console wrapper; icons.js is zero-dependency
  },
  {
    id: 'unsafe-innerhtml',
    pattern: /\.innerHTML\s*=\s*`[^`]*\$\{(?!(?:icon|escapeHTML))/,
    message: 'Unsafe innerHTML with unescaped interpolation. Use escapeHTML() for user-facing text or textContent for plain text.',
    exempt: [
      'access-control.js',      // Static markup only, no user input
      'lightbox.js',             // Uses icons/escapeHTML — regex can't distinguish all safe patterns
      'interaction-base.js',     // ${type} is framework-controlled; message uses escapeHTML
      'fill-in.js',              // All dynamic values escaped via escapeHTML; regex can't detect pre-escaped vars
      'AssessmentUI.js',         // Interpolates config titles, icon output, CSS classes — all author-controlled
      'NavigationUI.js',         // Interpolates menu labels, icon output — all author-controlled
    ],
  },
];

/**
 * Recursively collect .js files from a directory.
 */
function collectJsFiles(dir, result) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(fullPath, result);
    } else if (entry.name.endsWith('.js')) {
      result.push(fullPath);
    }
  }
}

/**
 * Check that generated narration audio is in sync with the narration text in
 * each slide. Emits warnings when:
 *   - The .mp3 exists but the cached hash differs from current text+settings (stale)
 *   - Narration text is defined but no .mp3 exists (missing)
 *
 * Silent when:
 *   - The slide has no narration export
 *   - No audio file exists AND no cache entry (treat as "narration not yet
 *     generated" — author may not have configured TTS yet)
 *   - The narration cache file is absent (can't determine staleness; avoids
 *     false positives on freshly cloned repos)
 *
 * Opt out via courseConfig.lint.narrationFreshness === false.
 *
 * @param {Array} slides   - Flattened slide list.
 * @param {string} coursePath - Path to the course directory (contains slides/).
 * @param {string[]} warnings - Output array; warnings are pushed in place.
 */
export function checkNarrationFreshness(slides, coursePath, warnings) {
  const slidesDir = path.join(coursePath, 'slides');
  const audioDir = path.join(coursePath, 'assets', 'audio');
  // Cache file lives at the project root, one level above coursePath.
  const projectRoot = path.dirname(coursePath);
  const cacheFile = path.join(projectRoot, '.narration-cache.json');

  const cacheLoaded = fs.existsSync(cacheFile);
  const cache = cacheLoaded ? loadNarrationCache(cacheFile) : {};

  for (const slide of slides) {
    if (!slide.component || !slide.component.startsWith('@slides/')) continue;

    const slideFileName = slide.component.replace('@slides/', '');
    const slideFilePath = path.join(slidesDir, slideFileName);
    if (!fs.existsSync(slideFilePath)) continue;

    const baseName = slideFileName.replace(/\.js$/, '');

    let items;
    try {
      items = parseSlideNarration(slideFilePath, baseName, audioDir);
    } catch {
      continue;
    }
    if (!items) continue;

    const sourceSrc = `@slides/${slideFileName}`;

    for (const item of items) {
      const cacheKey = narrationCacheKey(sourceSrc, item.key);
      const audioExists = fs.existsSync(item.outputPath);

      // Per spec: if no audio file exists, do NOT warn — author may not have
      // generated narration yet (TTS provider may not even be configured).
      if (!audioExists) continue;

      const status = classifyNarrationFreshness({
        item,
        cachedHash: cache[cacheKey],
        audioExists,
        cacheLoaded
      });

      if (status === 'stale') {
        const keyLabel = item.key === 'slide' ? '' : ` (key: "${item.key}")`;
        const relAudio = path.relative(projectRoot, item.outputPath).replace(/\\/g, '/');
        warnings.push(
          `Slide "${slide.id}": narration audio is stale${keyLabel} \u2014 text changed since ${relAudio} was generated. Run \`coursecode narration\` to regenerate.`
        );
      }
      // 'unknown' (cache file missing): silent — avoids noise on fresh clones.
      // 'ok': silent.
    }
  }
}

/**
 * Lint framework JS source files for banned logging/error patterns.
 * Prevents regression to pre-unified-logger patterns.
 *
 * @returns {{ warnings: string[] }} Lint warnings
 */
export function lintFrameworkJs() {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const frameworkRoot = path.dirname(__dirname);
  const jsDir = path.join(frameworkRoot, 'framework', 'js');
  const warnings = [];

  if (!fs.existsSync(jsDir)) return { warnings };

  const jsFiles = [];
  collectJsFiles(jsDir, jsFiles);

  for (const file of jsFiles) {
    // Skip vendor files entirely
    if (file.includes(`${path.sep}vendor${path.sep}`)) continue;

    const basename = path.basename(file);
    const relPath = path.relative(jsDir, file);

    try {
      const source = fs.readFileSync(file, 'utf-8');
      const lines = source.split('\n');

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // Skip comments
        const trimmed = line.trimStart();
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;

        for (const rule of BANNED_JS_PATTERNS) {
          if (rule.exempt.includes(basename)) continue;
          if (rule.pattern.test(line)) {
            warnings.push(
              `[${rule.id}] ${relPath}:${i + 1} — ${rule.message}`
            );
          }
        }
      }
    } catch {
      // Skip unreadable files
    }
  }

  return { warnings };
}
