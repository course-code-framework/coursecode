/**
 * Regression tests: the parser must read slides the way JavaScript and the
 * browser do, whatever quoting, comments or constants the author used.
 */
import { describe, expect, it } from 'vitest';
import {
    extractAssessment, extractInteractions, extractNarration, parseElements, parseSlideSource
} from '../../lib/course-parser.js';

describe('elements', () => {
    it('ignores commented-out markup and > inside attributes', () => {
        const elements = parseElements('<!-- <p>Old</p> --><p title="a > b">New</p>');
        expect(elements).toHaveLength(1);
        expect(elements[0]).toMatchObject({ innerText: 'New', attributes: { title: 'a > b' } });
    });

    it('does not let a stray closing tag shift later elements', () => {
        const elements = parseElements('<div><p>One</p></span><p>Two</p></div>');
        expect(elements.map(el => el.path)).toEqual(['div.0', 'div.0/p.0', 'div.0/p.1']);
        expect(elements[2].innerText).toBe('Two');
    });

    it('separates words on either side of a line break', () => {
        expect(parseElements('<p>one<br>two</p>')[0].innerText).toBe('one two');
    });

    it('reads a template with nested templates and braces', () => {
        const { elements } = parseSlideSource('root.innerHTML = `<p>A</p>${list.map(i => `<li>${i ? "}" : "`"}</li>`).join("")}<p>B</p>`;', 's');
        expect(elements.filter(el => el.tag === 'p').map(el => el.innerText)).toEqual(['A', 'B']);
    });
});

describe('interactions', () => {
    it('reads apostrophes, escapes, comments and constants', () => {
        const [question] = extractInteractions(`
            const choices = [{ value: 'a', text: "It's a {brace}" }];
            createMultipleChoiceQuestion({
                // id: 'old',
                id: 'q1', prompt: 'Don\\'t ' + 'panic', choices, correctAnswer: 'a'
            });`, 's');
        expect(question).toMatchObject({ id: 'q1', prompt: 'Don\'t panic', choices: [{ value: 'a', text: 'It\'s a {brace}' }] });
    });

    it('ignores commented-out questions', () => {
        expect(extractInteractions('// createTrueFalseQuestion({ id: "old", prompt: "x" });', 's')).toEqual([]);
    });
});

describe('assessments and narration', () => {
    it('reads all settings and the question banks', () => {
        const assessment = extractAssessment(`
            const banks = [{ id: 'b', selectCount: 1, questions: [{ id: 'q', type: 'true-false', prompt: 'P', correctAnswer: true }] }];
            export const config = { id: 'exam', assessmentId: 'exam', settings: { passingScore: 80, attemptsBeforeRemedial: 2 }, questionBanks: banks };`, 'exam');
        expect(assessment.settings).toEqual({ passingScore: 80, attemptsBeforeRemedial: 2 });
        expect(assessment.questionBanks[0].questions[0].id).toBe('q');
    });

    it('reads narration containing quotes and escapes', () => {
        expect(extractNarration('export const narration = \'It\\\'s "here"\';')).toEqual({ slide: 'It\'s "here"' });
    });
});
