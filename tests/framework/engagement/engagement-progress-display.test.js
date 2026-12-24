import { describe, expect, it } from 'vitest';
import strategies from '../../../framework/js/engagement/requirement-strategies.js';
import { calculateProgress, formatTimeHuman } from '../../../framework/js/engagement/engagement-progress.js';

const ctx = (seconds = 0, flags = {}) => ({
    slideId: 's',
    formatTime: formatTimeHuman,
    stateManager: {
        getDomainState: key => ({ sessionData: { slideDurations: { s: seconds * 1000 } }, flags })[key]
    }
});
const flag = key => ({ type: 'flag', key, message: `Do ${key}` });

describe('engagement progress shown to the learner', () => {
    it('never shows an unfinished slide as 100% complete', () => {
        const result = calculateProgress('s', {}, [{ type: 'timeOnSlide', minSeconds: 600 }], strategies, ctx(598));
        expect(result.percentage).toBe(99);
        expect(result.tooltip).toContain('Please spend');
    });

    it('mode "any" is complete, and its progress measured, by the furthest requirement', () => {
        const requirements = [flag('a'), flag('b')];
        const done = calculateProgress('s', {}, requirements, strategies, ctx(0, { a: true }), { mode: 'any' });
        expect(done.percentage).toBe(100);
        expect(done.tooltip).toBe('All requirements complete');
        expect(calculateProgress('s', {}, requirements, strategies, ctx(), { mode: 'any' }).tooltip).toBe('Do a or Do b');
    });

    it('the engagement-level message replaces the generated tooltip until complete', () => {
        const options = { message: 'Explore everything first' };
        expect(calculateProgress('s', {}, [flag('a')], strategies, ctx(), options).tooltip).toBe('Explore everything first');
        expect(calculateProgress('s', {}, [flag('a')], strategies, ctx(0, { a: 1 }), options).tooltip).toBe('All requirements complete');
    });

    it('timeOnSlide written with "seconds" is enforced', () => {
        const result = strategies.timeOnSlide.evaluate({ type: 'timeOnSlide', seconds: 30 }, {}, ctx(5));
        expect(result.met).toBe(false);
        expect(result.required).toBe(30);
    });
});
