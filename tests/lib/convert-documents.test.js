/**
 * Regression tests for `coursecode convert` on real document files.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ZipArchive } from 'archiver';
import { convert, pptxToMarkdown } from '../../lib/convert.js';

let work;
let out;

beforeEach(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-convert-'));
    out = path.join(work, 'out');
    vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    fs.rmSync(work, { recursive: true, force: true });
});

const logged = () => console.log.mock.calls.flat().join('\n');

function writePdf(file, text) {
    const stream = `BT /F1 12 Tf 50 700 Td (${text}) Tj ET`;
    const objects = [
        '<</Type/Catalog/Pages 2 0 R>>',
        '<</Type/Pages/Kids[3 0 R]/Count 1>>',
        '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
        `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
        '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = objects.map((body, i) => {
        const offset = pdf.length;
        pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
        return `${String(offset).padStart(10, '0')} 00000 n \n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
    fs.writeFileSync(file, pdf);
}

async function writePptx(file) {
    const zip = new ZipArchive();
    const done = new Promise((resolve, reject) => {
        const stream = fs.createWriteStream(file);
        stream.on('close', resolve);
        zip.on('error', reject);
        zip.pipe(stream);
    });
    const slide = text => `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    zip.append('<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>', { name: 'ppt/presentation.xml' });
    zip.append('<Relationships><Relationship Id="rId2" Type="x/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="x/slide" Target="slides/slide2.xml"/></Relationships>', { name: 'ppt/_rels/presentation.xml.rels' });
    zip.append(slide('shown second'), { name: 'ppt/slides/slide1.xml' });
    zip.append(slide('shown first'), { name: 'ppt/slides/slide2.xml' });
    await zip.finalize();
    await done;
}

describe('coursecode convert', () => {
    it('converts PDFs whose text contains percent signs', async () => {
        writePdf(path.join(work, 'targets.pdf'), 'Score 100% done, 50%25 left');
        await convert(work, { output: out });
        expect(fs.readFileSync(path.join(out, 'targets.md'), 'utf-8')).toContain('Score 100% done, 50%25 left');
    });

    it('writes PowerPoint text in presentation order', async () => {
        const deck = path.join(work, 'deck.pptx');
        await writePptx(deck);
        const { markdown, slideCount } = await pptxToMarkdown(deck);
        expect(slideCount).toBe(2);
        expect(markdown).toMatch(/# Slide 1\n\nshown first[\s\S]*# Slide 2\n\nshown second/);
    });

    it('keeps every document when two share a name', async () => {
        const src = path.join(work, 'src');
        fs.mkdirSync(path.join(src, 'a'), { recursive: true });
        fs.mkdirSync(path.join(src, 'b'));
        fs.writeFileSync(path.join(src, 'a', 'notes.md'), 'from a');
        fs.writeFileSync(path.join(src, 'b', 'notes.md'), 'from b');
        writePdf(path.join(src, 'notes.pdf'), 'from pdf');
        await convert(src, { output: out, flatten: true, overwrite: true });
        const contents = fs.readdirSync(out).map(f => fs.readFileSync(path.join(out, f), 'utf-8').trim());
        expect(contents.sort()).toEqual(['from a', 'from b', 'from pdf']);
    });

    it('fails the command when nothing could be converted', async () => {
        fs.writeFileSync(path.join(work, 'broken.docx'), 'not a docx');
        await convert(work, { output: out });
        expect(process.exitCode).toBe(1);
        expect(logged()).toContain('1 failed');
    });

    it('ignores Office lock files', async () => {
        fs.writeFileSync(path.join(work, '~$policy.docx'), 'lock');
        fs.writeFileSync(path.join(work, 'policy.md'), 'policy');
        await convert(work, { output: out });
        expect(process.exitCode).toBeUndefined();
        expect(logged()).not.toContain('~$policy');
    });

    it('dry run agrees with --overwrite', async () => {
        fs.mkdirSync(out);
        fs.writeFileSync(path.join(work, 'policy.md'), 'new');
        fs.writeFileSync(path.join(out, 'policy.md'), 'old');
        await convert(path.join(work, 'policy.md'), { output: out, dryRun: true, overwrite: true });
        expect(logged()).not.toContain('would skip');
        expect(logged()).toContain('would overwrite');
    });
});
