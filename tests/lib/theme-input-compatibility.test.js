import { it, expect } from 'vitest';
import { transformThemeCss, setThemeToken } from '../../lib/theme-css.js';

it('retains an existing brand variable instead of mapping it onto itself', () => {
    const css = transformThemeCss(':root { --brand-blue: #003b71; --palette-blue: var( --brand-blue ); }');
    expect(css).toContain('--brand-blue: #003b71');
    expect(css).not.toContain('var(');
    expect(transformThemeCss(css)).toBe(css);
});

it('edits and resets the base brand without touching dark overrides or comments', () => {
    const dark = '[data-theme="dark"] { --palette-blue: #aaccee; }';
    const original = dark + ' :root { /* --palette-blue: #111111; */ --palette-blue: #001122; }';
    const edit = setThemeToken(original, '--brand-blue', '#006699').css;
    expect(edit).toContain('#006699');
    expect(edit).toContain(dark);
    const reset = setThemeToken(edit, '--brand-blue', null).css;
    expect(reset).not.toContain('#006699');
    expect(reset).toContain(dark);
    expect(reset).toContain('/* --palette-blue: #111111; */');
});
