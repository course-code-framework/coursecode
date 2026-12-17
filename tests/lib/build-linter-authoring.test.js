/**
 * Build linter: branding.logo path/asset checks and checkbox option markup.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateBrandingLogo, validateCheckboxOptionMarkup } from '../../lib/build-linter.js';

const temporaryDirectories = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

function courseWithLogo(relativePath = 'images/logo.svg') {
    const coursePath = fs.mkdtempSync(path.join(os.tmpdir(), 'coursecode-logo-lint-'));
    temporaryDirectories.push(coursePath);
    const filePath = path.join(coursePath, 'assets', ...relativePath.split('/'));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, '<svg xmlns="http://www.w3.org/2000/svg"/>');
    return coursePath;
}

function lintLogo(logo, coursePath = courseWithLogo()) {
    const errors = [];
    const warnings = [];
    validateBrandingLogo({ branding: { logo } }, coursePath, errors, warnings);
    return { errors, warnings };
}

describe('validateBrandingLogo', () => {
    it.each([
        ['assets/images/logo.svg'],
        ['course/assets/images/logo.svg'],
        ['./course/assets/images/logo.svg']
    ])('accepts existing logo %s', (logo) => {
        expect(lintLogo(logo)).toEqual({ errors: [], warnings: [] });
    });

    it('decodes percent-encoded file names before checking the file', () => {
        const coursePath = courseWithLogo('images/my logo.svg');
        expect(lintLogo('assets/images/my%20logo.svg?v=2', coursePath)).toEqual({ errors: [], warnings: [] });
    });

    it('reports a missing local logo as an error', () => {
        const { errors } = lintLogo('assets/images/missing.svg');
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain('local course asset not found: course/assets/images/missing.svg');
    });

    it('reports a directory instead of a file as missing', () => {
        const { errors } = lintLogo('assets/images', courseWithLogo());
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain('local course asset not found: course/assets/images');
    });

    it.each([
        ['javascript:alert(1)'],
        ['/assets/images/logo.svg'],
        ['//cdn.example.com/logo.svg'],
        ['http://cdn.example.com/logo.svg'],
        ['assets/../course-config.js'],
        ['assets/%2e%2e/%2e%2e/package.json'],
        ['images/logo.svg']
    ])('reports unsafe logo %s as an error without touching the file system', (logo) => {
        const { errors, warnings } = lintLogo(logo);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain('branding.logo');
        expect(warnings).toHaveLength(0);
    });

    it('warns that remote https logos are not packaged', () => {
        const { errors, warnings } = lintLogo('https://cdn.example.com/logo.svg');
        expect(errors).toHaveLength(0);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('remote URL');
    });

    it('ignores courses without a logo', () => {
        const errors = [];
        const warnings = [];
        validateBrandingLogo({}, '/nonexistent', errors, warnings);
        validateBrandingLogo({ branding: { logo: '' } }, '/nonexistent', errors, warnings);
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
    });

    it('passes the template course logo', () => {
        const templateCourse = path.resolve('template/course');
        const errors = [];
        const warnings = [];
        validateBrandingLogo({ branding: { logo: './course/assets/images/logo.svg' } }, templateCourse, errors, warnings);
        expect(errors).toEqual([]);
    });
});

function lintCheckboxes(source) {
    const warnings = [];
    validateCheckboxOptionMarkup('slide-1', source, warnings);
    return warnings;
}

describe('validateCheckboxOptionMarkup', () => {
    it('accepts the documented label markup', () => {
        expect(lintCheckboxes(`
            <div class="checkbox-group" data-component="checkbox-group">
              <label class="checkbox-option">
                <input type="checkbox" value="a">
                <span class="checkbox-custom"></span>
                <div class="checkbox-label">A</div>
              </label>
            </div>`)).toEqual([]);
    });

    it('accepts div options with a separate label after the span', () => {
        expect(lintCheckboxes(`
            <div class="checkbox-option"><input type="checkbox" id="cb-a" value="a"><span class="checkbox-custom"></span><label for="cb-a" class="checkbox-label">A</label></div>`)).toEqual([]);
    });

    it('warns when span.checkbox-custom is missing, counting options', () => {
        const warnings = lintCheckboxes(`
            <label class="checkbox-option"><input type="checkbox" value="a"><div class="checkbox-label">A</div></label>
            <div class="checkbox-option"><input type="checkbox" id="b"><label for="b" class="checkbox-label">B</label></div>`);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('Slide "slide-1"');
        expect(warnings[0]).toContain('missing <span class="checkbox-custom"></span>');
        expect(warnings[0]).toContain('(2 options)');
    });

    it('warns when span.checkbox-custom comes before the input', () => {
        const warnings = lintCheckboxes(`
            <label class="checkbox-option"><span class="checkbox-custom"></span><input type="checkbox"><div class="checkbox-label">A</div></label>`);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('must be a sibling that comes after');
    });

    it('warns when span.checkbox-custom is not a sibling of the input', () => {
        const warnings = lintCheckboxes(`
            <div class="checkbox-option"><input type="checkbox" id="a"><label for="a"><span class="checkbox-custom"></span>A</label></div>`);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('must be a sibling');
    });

    it('accepts extra classes and single-quoted attributes', () => {
        expect(lintCheckboxes(`
            <label class='checkbox-option is-compact'><input class="sr-only" type='checkbox'><span class="checkbox-custom extra"></span><div class="checkbox-label">A</div></label>`)).toEqual([]);
    });

    it('ignores options without a checkbox input (radios, runtime-generated inputs) and unrelated classes', () => {
        expect(lintCheckboxes(`
            <label class="radio-option"><input type="radio" name="r"><span class="radio-custom"></span></label>
            <label class="checkbox-option">\${renderInput()}</label>
            <div class="checkbox-option-list"><input type="checkbox"></div>
            <div data-class="checkbox-option"><input type="checkbox"></div>`)).toEqual([]);
    });

    it('handles nested elements with the same tag inside a div option', () => {
        expect(lintCheckboxes(`
            <div class="checkbox-option">
              <div class="wrap"><input type="checkbox"></div>
            </div>
            <div class="after"><span class="checkbox-custom"></span></div>`)).toHaveLength(1);
    });

    it('passes the template UI showcase slide', () => {
        const source = fs.readFileSync(path.resolve('template/course/slides/example-ui-showcase.js'), 'utf8');
        expect(lintCheckboxes(source)).toEqual([]);
    });
});
