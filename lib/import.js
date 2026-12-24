/**
 * Import Command
 * 
 * Imports a PowerPoint file as a CourseCode presentation course.
 * Uses PowerPoint (via AppleScript on macOS) to export slides as PNGs,
 * extracts text to markdown, and scaffolds a complete course project.
 * 
 * Also supports --slides-dir for pre-exported slide images (no PowerPoint needed).
 */

import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { create, escapeSingleQuotedValue } from './create.js';
import { pptxToMarkdown } from './convert.js';

// ─── Core Logic ──────────────────────────────────────────────────────────────

/**
 * Import a PowerPoint into an existing course directory (in-place).
 * Pure logic — no process.exit(), no console output.
 * 
 * @param {string} pptxPath - Absolute path to .pptx file
 * @param {string} courseDir - Absolute path to course/ directory (e.g., /project/course)
 * @param {Object} [options]
 * @param {string} [options.slidesDir] - Pre-exported slide images directory (skips PowerPoint export)
 * @param {string} [options.title] - Course title (default: derived from the file name)
 * @returns {Promise<{slideCount: number, sourceFile: string, textExtracted: boolean}>}
 */
export async function importInPlace(pptxPath, courseDir, options = {}) {
    const ext = path.extname(pptxPath).toLowerCase();
    if (ext !== '.pptx') {
        throw new Error('Only .pptx files are supported.');
    }
    if (!fs.existsSync(pptxPath)) {
        throw new Error(`File not found: ${pptxPath}`);
    }

    // ── Acquire slide images ────────────────────────────────────
    let pngFiles;
    let tempDir = null;

    await assertSlideSource(options.slidesDir);

    if (options.slidesDir) {
        pngFiles = await findExportedPngs(path.resolve(options.slidesDir));
    } else {
        // Private, unique temp dir: works for root-owned global installs and
        // can't collide between concurrent imports.
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coursecode-pptx-'));

        try {
            exportSlidesToPng(pptxPath, tempDir);
            pngFiles = await findExportedPngs(tempDir);
        } catch (error) {
            await fsp.rm(tempDir, { recursive: true, force: true });
            throw new Error(`PowerPoint export failed: ${error.message}`);
        }
    }

    try {
        return await writeImportedSlides(pptxPath, ext, courseDir, pngFiles, options.title);
    } finally {
        if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true });
    }
}

/**
 * Throw when slide images can't be obtained, before anything is written.
 */
async function assertSlideSource(slidesDirOption) {
    if (slidesDirOption) {
        const slidesDir = path.resolve(slidesDirOption);
        if (!fs.existsSync(slidesDir)) {
            throw new Error(`Slides directory not found: ${slidesDir}`);
        }
        if ((await findExportedPngs(slidesDir)).length === 0) {
            throw new Error('No slide images found (.png, .jpg, .jpeg).');
        }
        return;
    }
    if (process.platform !== 'darwin') {
        throw new Error(
            'Automated PowerPoint export is only supported on macOS. ' +
            'Export slides to PNG manually and use the slidesDir option.'
        );
    }
    if (!detectPowerPoint()) {
        throw new Error(
            'Microsoft PowerPoint not found. ' +
            'Export slides to PNG manually and use the slidesDir option.'
        );
    }
}

async function writeImportedSlides(pptxPath, ext, courseDir, pngFiles, title) {
    if (pngFiles.length === 0) {
        throw new Error('No slide images found (.png, .jpg, .jpeg).');
    }

    // ── Copy images to assets/slides/ ───────────────────────────
    const assetsDir = path.join(courseDir, 'assets', 'slides');
    await fsp.mkdir(assetsDir, { recursive: true });

    for (const [i, png] of pngFiles.entries()) {
        const imgExt = path.extname(png.name).toLowerCase();
        const destName = `slide-${String(i + 1).padStart(2, '0')}${imgExt}`;
        await fsp.copyFile(png.path, path.join(assetsDir, destName));
    }

    // ── Clear existing slides ───────────────────────────────────
    const slidesDir = path.join(courseDir, 'slides');
    await fsp.mkdir(slidesDir, { recursive: true });
    const existingSlides = await fsp.readdir(slidesDir);
    for (const file of existingSlides) {
        if (file.endsWith('.html') || file.endsWith('.js')) {
            await fsp.unlink(path.join(slidesDir, file));
        }
    }

    // ── Generate slide modules ─────────────────────────────────
    for (let i = 0; i < pngFiles.length; i++) {
        const slideNum = i + 1;
        const paddedNum = String(slideNum).padStart(2, '0');
        const imgExt = path.extname(pngFiles[i].name).toLowerCase();
        const source = generateSlideModule(paddedNum, imgExt);
        await fsp.writeFile(
            path.join(slidesDir, `slide-${paddedNum}.js`),
            source,
            'utf-8'
        );
    }

    // ── Extract text to references ──────────────────────────────
    let textExtracted = false;
    try {
        const markdown = (await pptxToMarkdown(pptxPath)).markdown;
        if (markdown) {
            const refsDir = path.join(courseDir, 'references', 'converted');
            await fsp.mkdir(refsDir, { recursive: true });
            await fsp.writeFile(
                path.join(refsDir, `${path.basename(pptxPath, ext)}.md`),
                markdown,
                'utf-8'
            );
            textExtracted = true;
        }
    } catch {
        // Text extraction is best-effort
    }

    // ── Write course-config.js ──────────────────────────────────
    const courseTitle = title || titleFromFileName(path.basename(pptxPath, path.extname(pptxPath)));
    const configContent = generateCourseConfig(courseTitle, pngFiles.length);
    await fsp.writeFile(
        path.join(courseDir, 'course-config.js'),
        configContent,
        'utf-8'
    );

    return {
        slideCount: pngFiles.length,
        sourceFile: path.basename(pptxPath),
        textExtracted
    };
}

// ─── CLI Entry Point ─────────────────────────────────────────────────────────

/**
 * CLI import command — creates a new project and imports PowerPoint into it.
 */
export async function importPresentation(source, options = {}) {
    const sourcePath = path.resolve(source);
    const ext = path.extname(sourcePath).toLowerCase();

    if (ext !== '.pptx') {
        console.error('\n❌ Only .pptx files are supported.\n');
        process.exit(1);
    }

    if (!fs.existsSync(sourcePath)) {
        console.error(`\n❌ File not found: ${sourcePath}\n`);
        process.exit(1);
    }

    try {
        await assertSlideSource(options.slidesDir);
    } catch (error) {
        console.error(`\n❌ Import failed: ${error.message}\n`);
        process.exit(1);
    }

    const name = options.name || path.basename(sourcePath, ext).toLowerCase().replace(/[^a-z0-9]+/g, '-');

    console.log(`\n📊 Importing PowerPoint: ${path.basename(sourcePath)}`);
    console.log(`   Project name: ${name}\n`);

    // Create blank project (no example slides — they'd just be deleted)
    console.log('   ⏳ Creating course project...\n');
    const createdProject = await create(name, { blank: true, install: options.install, plugin: options.plugin });

    const targetDir = createdProject.targetDir;
    const courseDir = path.join(targetDir, 'course');

    // Import presentation in-place
    console.log('\n   ⏳ Importing presentation slides...');

    try {
        const result = await importInPlace(sourcePath, courseDir, {
            slidesDir: options.slidesDir,
            title: options.name
        });

        console.log(`   ✅ ${result.slideCount} presentation slides created`);
        if (result.textExtracted) {
            console.log('   ✅ Text extracted to markdown');
        }

        console.log(`
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
✅ Presentation imported successfully!
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

   ${result.slideCount} slides from "${result.sourceFile}" → "${createdProject.directoryName}/"

   Next steps:

   cd ${createdProject.directoryName}
   coursecode preview       # Preview the presentation
   coursecode build         # Build SCORM/cmi5 package

   Enhance with AI:
   - Add assessments between slides
   - Replace image slides with interactive HTML
   - Add engagement tracking requirements
   - Reference: course/references/converted/ for slide text

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
`);
    } catch (error) {
        console.error(`\n❌ Import failed: ${error.message}\n`);
        process.exit(1);
    }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Check if Microsoft PowerPoint is installed (macOS)
 */
function detectPowerPoint() {
    const appPaths = [
        '/Applications/Microsoft PowerPoint.app',
        path.join(process.env.HOME, 'Applications/Microsoft PowerPoint.app')
    ];
    return appPaths.some(p => fs.existsSync(p));
}

/**
 * AppleScript run by osascript. Paths arrive as argv (`on run argv`), so no
 * shell or AppleScript string quoting is ever involved.
 */
export const POWERPOINT_EXPORT_SCRIPT = `on run argv
    set pptxPath to item 1 of argv
    set outputDir to item 2 of argv
    tell application "Microsoft PowerPoint"
        activate
        open (POSIX file pptxPath)
        delay 2
        save active presentation in (POSIX file outputDir) as save as PNG
        close active presentation saving no
    end tell
end run`;

/**
 * Export PPTX slides to PNG via AppleScript (macOS)
 */
export function exportSlidesToPng(pptxPath, outputDir) {
    try {
        execFileSync('osascript', ['-e', POWERPOINT_EXPORT_SCRIPT, path.resolve(pptxPath), path.resolve(outputDir)], {
            timeout: 60000,
            stdio: 'pipe'
        });
    } catch (error) {
        throw new Error(`AppleScript failed: ${error.stderr?.toString() || error.message}`);
    }
}

/**
 * Find exported image files in directory, in natural (slide number) order.
 * Supports PNG, JPG, JPEG.
 */
async function findExportedPngs(dir) {
    const images = [];
    const imageExts = ['.png', '.jpg', '.jpeg'];

    async function scan(scanDir) {
        const entries = await fsp.readdir(scanDir, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = path.join(scanDir, entry.name);
            if (entry.name.startsWith('.')) continue;
            if (entry.isDirectory()) {
                await scan(fullPath);
            } else {
                const ext = path.extname(entry.name).toLowerCase();
                if (imageExts.includes(ext)) {
                    images.push({ path: fullPath, name: entry.name });
                }
            }
        }
    }

    await scan(dir);

    return images.sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }));
}

/**
 * Generate the module for a single slide (image wrapper)
 */
function generateSlideModule(paddedNum, imgExt = '.png') {
    return `export const slide = {
    render(_root, _context) {
        const container = document.createElement('div');
        container.innerHTML = \`
            <img src="course/assets/slides/slide-${paddedNum}${imgExt}" alt="Slide ${parseInt(paddedNum, 10)}" class="img-contain">
        \`;
        return container;
    }
};
`;
}

function titleFromFileName(baseName) {
    return baseName
        .replace(/[-_\s]+/g, ' ')
        .trim()
        .replace(/(^| )\S/g, c => c.toUpperCase());
}

/**
 * Generate course-config.js for presentation import
 */
function generateCourseConfig(title, slideCount) {
    const slides = [];
    for (let i = 1; i <= slideCount; i++) {
        const padded = String(i).padStart(2, '0');
        slides.push(`        {
            type: 'slide',
            id: 'slide-${padded}',
            component: '@slides/slide-${padded}.js',
            title: 'Slide ${i}',
            engagement: { required: false }
        }`);
    }

    return `/**
 * Course Configuration
 * Imported from PowerPoint presentation
 */
export const courseConfig = {
    metadata: {
        title: '${escapeSingleQuotedValue(title)}',
        version: '1.0.0',
        language: 'en'
    },
    source: 'powerpoint-import',
    layout: 'presentation',

    navigation: {
        sidebar: { enabled: false },
        breadcrumbs: { enabled: false }
    },

    slideDefaults: {
        contentWidth: 'full'
    },

    structure: [
${slides.join(',\n')}
    ]
};
`;
}
