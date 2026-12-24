/**
 * Convert Command
 * 
 * Converts docx, pptx, pdf, and md files to the converted references directory.
 */

import fs from 'fs/promises';
import path from 'path';

const SUPPORTED_EXTENSIONS = ['.docx', '.pptx', '.pdf', '.md'];

/**
 * Main convert function
 */
export async function convert(source, options) {
    const {
        output = './course/references/converted',
        format = 'all',
        dryRun = false,
        overwrite = false,
        flatten = false,
        pdfJson = false
    } = options;

    console.log('\n📄 Converting documents to markdown...\n');

    // Resolve paths
    const sourcePath = path.resolve(source);
    const outputPath = path.resolve(output);

    // Check if source exists
    try {
        await fs.access(sourcePath);
    } catch {
        console.error(`❌ Source path not found: ${sourcePath}`);
        process.exit(1);
    }

    // Determine if source is file or directory
    const sourceStat = await fs.stat(sourcePath);
    const isDirectory = sourceStat.isDirectory();

    // Find files to convert
    let files = [];
    if (isDirectory) {
        files = await findFiles(sourcePath, format);
    } else {
        const ext = path.extname(sourcePath).toLowerCase();
        if (SUPPORTED_EXTENSIONS.includes(ext)) {
            if (format === 'all' || format === ext.slice(1)) {
                files = [sourcePath];
            }
        }
    }

    // Filter by format if specified
    if (format !== 'all') {
        const targetExt = `.${format}`;
        files = files.filter(f => path.extname(f).toLowerCase() === targetExt);
    }

    if (files.length === 0) {
        console.log(`  Source: ${sourcePath}\n`);
        console.log('  No supported files found (.docx, .pptx, .pdf, .md)\n');
        console.log(`  Place source documents in ${source} and try again.\n`);
        return;
    }

    const outputNames = planOutputNames(files, sourcePath, outputPath, flatten, isDirectory);

    console.log(`  Source: ${sourcePath}`);
    console.log(`  Output: ${outputPath}\n`);

    if (dryRun) {
        console.log('  Would convert:');
        let wouldConvert = 0;
        for (const file of files) {
            const outputName = outputNames.get(file);
            const relativeOut = path.relative(outputPath, outputName);
            const exists = await fileExists(outputName);
            const suffix = exists ? (overwrite ? ' (exists, would overwrite)' : ' (exists, would skip)') : '';
            if (!exists || overwrite) wouldConvert++;
            console.log(`    ${path.basename(file)} → ${relativeOut}${suffix}`);
        }
        console.log(`\n  ${files.length} files found, ${wouldConvert} would be converted.\n`);
        return;
    }

    // Create output directory
    await fs.mkdir(outputPath, { recursive: true });

    // Convert files
    let converted = 0;
    let skipped = 0;
    let failed = 0;

    for (const file of files) {
        const outputFile = outputNames.get(file);
        const ext = path.extname(file).toLowerCase();
        const exists = await fileExists(outputFile);

        if (exists && !overwrite) {
            console.log(`  ⊘ ${path.basename(file)} → skipped (already exists, use --overwrite)`);
            skipped++;
            continue;
        }

        try {
            const result = await convertFile(file);
            
            // Ensure output directory exists
            await fs.mkdir(path.dirname(outputFile), { recursive: true });
            
            // Write output
            // Write output
            await fs.writeFile(outputFile, result.markdown, 'utf-8');

            // PDF structure sidecar is optional because it is much larger/token-heavier than markdown.
            if (result.data && pdfJson) {
                const jsonPath = outputFile.replace(/\.md$/, '.json');
                await fs.writeFile(jsonPath, JSON.stringify(result.data, null, 2), 'utf-8');
            }

            let suffix = '';
            if (ext === '.md') {
                suffix = ' (copied)';
            } else if (ext === '.pptx' && result.slideCount) {
                suffix = ` (${result.slideCount} slides)`;
            }
            if (result.warnings?.length > 0) {
                console.log(`  ⚠ ${path.basename(file)} → ${path.basename(outputFile)}${suffix} (review recommended)`);
            } else {
                console.log(`  ✓ ${path.basename(file)} → ${path.basename(outputFile)}${suffix}`);
            }
            converted++;
        } catch (error) {
            console.log(`  ✗ ${path.basename(file)} → failed: ${error.message}`);
            failed++;
        }
    }

    console.log(`\nDone! ${converted} converted, ${skipped} skipped${failed ? `, ${failed} failed` : ''}.`);
    // A folder with one bad document still succeeds: Desktop converts the whole
    // references folder each time a document is added.
    if (failed > 0 && converted === 0) process.exitCode = 1;

    // Show next steps only if we converted files
    if (converted > 0) {
        printNextSteps(outputPath);
    }
}

/**
 * Find all supported files in a directory recursively
 */
async function findFiles(dir, format) {
    const files = [];
    const entries = await fs.readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        
        if (entry.isDirectory()) {
            // Skip md output directory to avoid confusion
            if (entry.name === 'converted') continue;
            const subFiles = await findFiles(fullPath, format);
            files.push(...subFiles);
        } else if (entry.isFile() && !entry.name.startsWith('~$')) { // ~$ = Office lock file
            const ext = path.extname(entry.name).toLowerCase();
            if (SUPPORTED_EXTENSIONS.includes(ext)) {
                files.push(fullPath);
            }
        }
    }

    return files;
}

/**
 * Get output filename for a source file
 */
function getOutputName(file, sourcePath, outputPath, flatten, isSourceDir) {
    const baseName = path.basename(file, path.extname(file)) + '.md';
    
    if (flatten || !isSourceDir) {
        return path.join(outputPath, baseName);
    }

    // Preserve directory structure
    const relativePath = path.relative(sourcePath, file);
    const relativeDir = path.dirname(relativePath);
    return path.join(outputPath, relativeDir, baseName);
}

/**
 * Map each source file to its output file. Documents that would land on the
 * same name (report.docx and report.pdf) get distinct ones: report.md, report-pdf.md.
 */
function planOutputNames(files, sourcePath, outputPath, flatten, isSourceDir) {
    const names = new Map();
    const taken = new Set();

    for (const file of [...files].sort()) {
        const preferred = getOutputName(file, sourcePath, outputPath, flatten, isSourceDir);
        const base = preferred.slice(0, -'.md'.length);
        const typed = `${base}-${path.extname(file).slice(1).toLowerCase()}`;
        let candidate = preferred;
        for (let n = 1; taken.has(candidate.toLowerCase()); n++) {
            candidate = n === 1 ? `${typed}.md` : `${typed}-${n}.md`;
        }
        taken.add(candidate.toLowerCase());
        names.set(file, candidate);
    }

    return names;
}

/**
 * Check if file exists
 */
async function fileExists(filePath) {
    try {
        await fs.access(filePath);
        return true;
    } catch {
        return false;
    }
}

/**
 * Convert a single file based on its extension
 */
async function convertFile(filePath) {
    const ext = path.extname(filePath).toLowerCase();

    switch (ext) {
        case '.docx':
            return await convertDocx(filePath);
        case '.pptx':
            return await pptxToMarkdown(filePath);
        case '.pdf':
            return await convertPdf(filePath);
        case '.md':
            return await copyMd(filePath);
        default:
            throw new Error(`Unsupported format: ${ext}`);
    }
}

/**
 * Convert DOCX to markdown using mammoth
 */
async function convertDocx(filePath) {
    const mammoth = await import('mammoth');
    const result = await mammoth.convertToMarkdown({ path: filePath });
    const sanitized = replaceEmbeddedDataImages(result.value);
    const warnings = result.messages.filter(m => m.type === 'warning');

    if (sanitized.omittedImageCount > 0) {
        warnings.push({
            type: 'warning',
            message: `Omitted ${sanitized.omittedImageCount} embedded image payload(s). Review the source document for visual content.`
        });
    }
    
    return {
        markdown: sanitized.markdown,
        warnings
    };
}

/**
 * Replace mammoth's inline base64 image output with compact review markers.
 * Reference Markdown is consumed by AI authoring tools, where multi-megabyte
 * data URIs waste context and do not preserve useful visual meaning.
 */
export function replaceEmbeddedDataImages(markdown) {
    let omittedImageCount = 0;
    const sanitized = markdown.replace(
        /!\[([^\]]*)\]\(data:image\/[^;]+;base64,[^)]+\)/gi,
        (_match, altText) => {
            omittedImageCount++;
            const label = altText?.trim() ? `: ${altText.trim()}` : '';
            return `*[Embedded image omitted${label}. Review the source document for visual content.]*`;
        }
    );

    return { markdown: sanitized, omittedImageCount };
}

/**
 * Convert PPTX to markdown using node-pptx-parser
 */
export async function pptxToMarkdown(filePath) {
    const PptxParser = (await import('node-pptx-parser')).default;
    
    const parser = new PptxParser(filePath);
    const slides = sortByPresentationOrder(await parser.parse());
    
    let markdown = '';
    let slideNum = 0;

    for (const slide of slides) {
        const texts = parser.extractTextFromSlide(slide.parsed);
        slideNum++;
        markdown += `# Slide ${slideNum}\n\n`;

        // Add slide text content
        for (const text of texts) {
            if (text && text.trim()) {
                markdown += `${text.trim()}\n\n`;
            }
        }

        markdown += '---\n\n';
    }

    return {
        markdown: markdown.trim(),
        slideCount: slideNum,
        warnings: []
    };
}

/**
 * The parser returns slides in relationship-file order; the order learners see
 * is the slide ID list in presentation.xml.
 */
function sortByPresentationOrder({ presentation, slides }) {
    const slideIds = presentation.parsed['p:presentation']?.['p:sldIdLst']?.[0]?.['p:sldId'] || [];
    const order = new Map(slideIds.map((entry, index) => [entry.$['r:id'], index]));
    const position = slide => order.get(slide.id) ?? slides.length;
    return [...slides].sort((a, b) => position(a) - position(b));
}

/**
 * Convert PDF to markdown/json using pdf2json custom parser
 */
async function convertPdf(filePath) {
    const { parsePdfStructure } = await import('./pdf-structure.js');
    const structure = await parsePdfStructure(filePath);

    // Convert structure to Markdown
    let markdown = '';
    for (const element of structure.elements) {
        if (element.type.startsWith('h')) {
            const level = element.type.substring(1);
            markdown += `${'#'.repeat(parseInt(level))} ${element.text}\n\n`;
        } else {
            markdown += `${element.text}\n\n`;
        }
    }

    return {
        markdown: markdown.trim(),
        data: structure, // Return structured data for JSON output if needed
        warnings: []
    };
}

/**
 * Copy markdown files directly (they're already in the right format)
 */
async function copyMd(filePath) {
    const content = await fs.readFile(filePath, 'utf-8');
    return {
        markdown: content,
        warnings: []
    };
}

/**
 * Print next steps for AI-assisted workflow
 */
function printNextSteps(outputPath) {
    const relativeOutput = path.relative(process.cwd(), outputPath);
    
    console.log(`
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📋 Next steps (AI-assisted workflow):
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. CREATE OUTLINE: Ask your AI assistant to reference:
   - framework/docs/COURSE_OUTLINE_GUIDE.md
   - framework/docs/COURSE_AUTHORING_GUIDE.md
   - ${relativeOutput}/*.md (your converted files)

2. IMPLEMENT COURSE: Then reference:
   - framework/docs/COURSE_AUTHORING_GUIDE.md
   - your-outline.md

Attach files using your AI tool's method (drag-drop, @file, #file, etc.)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
`);
}
