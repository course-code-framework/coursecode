import { describe, expect, it, vi } from 'vitest';
import { applySequenceInserts } from '../../../framework/js/utilities/course-helpers.js';

vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

function order(...specs) {
    const slides = specs.map(([id, insert], index) => ({ id, index, navigation: { sequence: insert ? { insert } : null } }));
    const indexById = Object.fromEntries(slides.map(slide => [slide.id, slide.index]));
    const menu = [{ type: 'section', children: slides.map(({ id, index }) => ({ type: 'slide', id, slideIndex: index })) }];
    applySequenceInserts(slides, indexById, menu);
    const ids = slides.map(slide => slide.id);
    expect(slides.map(slide => slide.index)).toEqual(ids.map((_, i) => i));
    for (const item of menu[0].children) expect(ids[item.slideIndex]).toBe(item.id);
    expect(ids.map(id => indexById[id])).toEqual(ids.map((_, i) => i));
    return ids;
}

describe('navigation.sequence.insert', () => {
    it('moves a slide after the slide it names', () => {
        expect(order(['intro'], ['exam'], ['summary'], ['remedial', { position: 'after', slideId: 'exam' }]))
            .toEqual(['intro', 'exam', 'remedial', 'summary']);
    });

    it('moves a slide before the slide it names', () => {
        expect(order(['intro'], ['exam'], ['prep', { position: 'before', slideId: 'exam' }]))
            .toEqual(['intro', 'prep', 'exam']);
    });

    it('keeps several inserts at one place in their declared order', () => {
        const after = { position: 'after', slideId: 'exam' };
        const before = { position: 'before', slideId: 'exam' };
        expect(order(['exam'], ['end'], ['r1', after], ['r2', after], ['p1', before], ['p2', before]))
            .toEqual(['p1', 'p2', 'exam', 'r1', 'r2', 'end']);
    });

    it('leaves a slide in place when the named slide does not exist', () => {
        expect(order(['a'], ['b', { position: 'after', slideId: 'nope' }], ['c'])).toEqual(['a', 'b', 'c']);
    });
});
