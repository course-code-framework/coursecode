/**
 * Scaffold commands — create, clean, and generate course files
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { escapeSingleQuotedValue } from './create.js';

const TEMPLATE_ASSETS_DIR = fileURLToPath(new URL('../template/course/assets', import.meta.url));

/**
 * Minimal course-config.js content for blank projects
 */
const MINIMAL_CONFIG = `export const courseConfig = {
    metadata: {
        title: 'Course Title',
        description: 'Course description',
        version: '1.0.0',
        language: 'en'
    },
    layout: 'article',
    structure: [
        {
            type: 'slide',
            id: 'intro',
            component: '@slides/intro.js',
            title: 'Introduction',
            engagement: { required: false }
        }
    ],
    navigation: {
        sidebar: { enabled: true }
    },
    environment: {
        automation: { enabled: true, exposeCorrectAnswers: true }
    }
};
`;

const DEMO_ASSETS = [
    'docs/example_md_1.md',
    'docs/example_md_2.md',
    'docs/example_pdf_1_thumbnail.png',
    'docs/example_pdf_2.pdf',
    'images/course-architecture.svg',
    'images/logo.svg',
    'widgets/counter-demo.html',
    'widgets/gravity-painter.html'
];

/**
 * Minimal slide template
 */
function slideTemplate(id) {
    const title = id.replace(/[-_]/g, ' ')
        .replace(/(^| )\w/g, c => c.toUpperCase())
        .replace(/&/g, '&amp;').replace(/</g, '&lt;') // HTML
        .replace(/[\\`]|\$\{/g, '\\$&'); // template literal
    return `export const slide = {
    render(_root, _context) {
        const container = document.createElement('div');
        container.innerHTML = \`
            <h1>${title}</h1>
            <p>Content goes here.</p>
        \`;
        return container;
    }
};
`;
}

/**
 * Minimal assessment template
 */
function assessmentTemplate(rawId) {
    const id = escapeSingleQuotedValue(rawId);
    return `const { AssessmentManager } = CourseCode;

export const config = {
    id: '${id}',
    assessmentObjective: null,
    settings: {
        passingScore: 80,
        randomizeQuestions: false,
        allowUnansweredSubmission: true
    }
};

const questions = [
    {
        id: '${id}-q1',
        type: 'multiple-choice',
        prompt: 'Question text?',
        choices: [
            { value: 'a', text: 'Option A' },
            { value: 'b', text: 'Option B' },
            { value: 'c', text: 'Option C' }
        ],
        correctAnswer: 'a',
        feedback: {
            correct: 'Correct. Explain why this answer is right.',
            incorrect: 'Not quite. Explain the governing concept and point to the correct answer.'
        }
    }
];

export const slide = {
    assessmentId: config.id,
    render(_root, context = {}) {
        const container = document.createElement('div');
        const assessment = AssessmentManager.createAssessment({ ...config, questions });
        assessment.render(container, context);
        return container;
    }
};
`;
}

/**
 * Generic names like images/logo.svg may have been replaced with the author's
 * own file, so those only count as demo assets while identical to the template.
 */
function isUntouchedDemoAsset(assetPath, relativePath) {
    if (path.basename(relativePath).startsWith('example')) return true;
    const templatePath = path.join(TEMPLATE_ASSETS_DIR, relativePath);
    return fs.existsSync(templatePath) && fs.readFileSync(templatePath).equals(fs.readFileSync(assetPath));
}

/**
 * Remove all example-* files and reset config to minimal starter.
 * Looks for course/ directory relative to cwd or a provided base path.
 */
export function clean(options = {}) {
    const basePath = options.basePath || process.cwd();
    const coursePath = path.join(basePath, 'course');

    if (!fs.existsSync(coursePath)) {
        console.error('\n❌ No course/ directory found. Are you in a CourseCode project?\n');
        process.exit(1);
    }

    let removed = 0;

    // Remove example slides
    const slidesDir = path.join(coursePath, 'slides');
    if (fs.existsSync(slidesDir)) {
        for (const file of fs.readdirSync(slidesDir)) {
            if (file.startsWith('example-')) {
                fs.unlinkSync(path.join(slidesDir, file));
                removed++;
            }
        }
    }

    // Remove example audio
    const audioDir = path.join(coursePath, 'assets', 'audio');
    if (fs.existsSync(audioDir)) {
        for (const file of fs.readdirSync(audioDir)) {
            if (file.startsWith('example-')) {
                fs.unlinkSync(path.join(audioDir, file));
                removed++;
            }
        }
    }

    // Remove the known demo documents, images, and widgets without touching
    // any author-created assets that may already exist in the project.
    const assetsDir = path.join(coursePath, 'assets');
    for (const relativePath of DEMO_ASSETS) {
        const assetPath = path.join(assetsDir, relativePath);
        if (fs.existsSync(assetPath) && isUntouchedDemoAsset(assetPath, relativePath)) {
            fs.rmSync(assetPath, { force: true });
            removed++;
        }
    }

    // A freshly blank scaffold must not inherit the example narration cache.
    if (options.blank) {
        fs.rmSync(path.join(basePath, '.narration-cache.json'), { force: true });
    }

    // Rewrite course-config.js to minimal starter
    const configPath = path.join(coursePath, 'course-config.js');
    if (fs.existsSync(configPath)) {
        fs.writeFileSync(configPath, MINIMAL_CONFIG);
    }

    // Create the intro slide if it doesn't exist
    const introPath = path.join(slidesDir, 'intro.js');
    if (!fs.existsSync(introPath)) {
        fs.mkdirSync(slidesDir, { recursive: true });
        fs.writeFileSync(introPath, slideTemplate('intro'));
    }

    console.log(`\n✅ Cleaned project — removed ${removed} example file${removed !== 1 ? 's' : ''}, reset course-config.js\n`);
}

/**
 * Create a new slide file.
 */
export function newSlide(name) {
    const id = name.replace(/\.js$/, '');
    const slidePath = path.join(process.cwd(), 'course', 'slides', `${id}.js`);

    if (fs.existsSync(slidePath)) {
        console.error(`\n❌ Slide file already exists: course/slides/${id}.js\n`);
        process.exit(1);
    }

    fs.mkdirSync(path.dirname(slidePath), { recursive: true });
    fs.writeFileSync(slidePath, slideTemplate(id));
    console.log(`\n✅ Created slide: course/slides/${id}.js\n`);
}

/**
 * Create a new assessment file.
 */
export function newAssessment(name) {
    const id = name.replace(/\.js$/, '');
    const assessmentPath = path.join(process.cwd(), 'course', 'slides', `${id}.js`);

    if (fs.existsSync(assessmentPath)) {
        console.error(`\n❌ File already exists: course/slides/${id}.js\n`);
        process.exit(1);
    }

    fs.mkdirSync(path.dirname(assessmentPath), { recursive: true });
    fs.writeFileSync(assessmentPath, assessmentTemplate(id));
    console.log(`\n✅ Created assessment: course/slides/${id}.js\n`);
}

/**
 * Create a new course-config.js file.
 */
export function newConfig() {
    const configPath = path.join(process.cwd(), 'course', 'course-config.js');

    if (fs.existsSync(configPath)) {
        console.error('\n❌ course/course-config.js already exists. Use `coursecode clean` to reset it.\n');
        process.exit(1);
    }

    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, MINIMAL_CONFIG);
    console.log('\n✅ Created course/course-config.js\n');
}
