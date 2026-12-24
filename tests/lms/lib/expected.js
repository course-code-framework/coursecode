/** Values an LMS should hold for the test course, in each format's own vocabulary. */

const SCORM12 = {
    // One field holds completion and success
    status: { partial: 'incomplete', submitted: 'incomplete', passed: 'passed', failed: 'failed' },
    practice: { type: 'choice', response: 'mars,venus' },
    notes: { type: 'fill-in', response: 'hello,world' },
    patterns: { practice: 'mars,venus', notes: 'anything,anything' },
    exam: [
        { id: 'capital', type: 'choice', right: 'paris', wrong: 'lyon' },
        { id: 'primes', type: 'choice', right: 'two,five', wrong: 'two,four' },
        { id: 'sky', type: 'true-false', right: 't', wrong: 'f' },
        // SCORM 1.2 text is ASCII, so the driver escapes other characters
        { id: 'greeting', type: 'fill-in', right: 'Caf\\u00e9', wrong: 'Bank & S\\u00f6hne' },
        { id: 'sum', type: 'numeric', right: '2.5', wrong: '-3' },
        { id: 'languages', type: 'matching', right: 'html.Structure,css.Style', wrong: 'html.Style,css.Structure' },
        { id: 'order', type: 'sequencing', right: 'plan,build,ship', wrong: 'ship,build,plan' }
    ],
    wrongResult: 'wrong',
    // cmi.comments is a single field
    comments: list => [list.join('\n')]
};

const SCORM2004 = {
    status: { partial: 'incomplete, unknown', submitted: 'incomplete, unknown', passed: 'completed, passed', failed: 'completed, failed' },
    practice: { type: 'choice', response: 'mars[,]venus' },
    notes: { type: 'fill-in', response: 'hello[,]world' },
    patterns: { practice: 'mars[,]venus', notes: 'anything[,]anything' },
    exam: [
        { id: 'capital', type: 'choice', right: 'paris', wrong: 'lyon' },
        { id: 'primes', type: 'choice', right: 'two[,]five', wrong: 'two[,]four' },
        { id: 'sky', type: 'true-false', right: 'true', wrong: 'false' },
        { id: 'greeting', type: 'fill-in', right: 'Café', wrong: 'Bank & Söhne' },
        { id: 'sum', type: 'numeric', right: '2.5', wrong: '-3' },
        {
            id: 'languages',
            type: 'matching',
            right: 'html[.]Structure[,]css[.]Style',
            wrong: 'html[.]Style[,]css[.]Structure'
        },
        { id: 'order', type: 'sequencing', right: 'plan[,]build[,]ship', wrong: 'ship[,]build[,]plan' }
    ],
    wrongResult: 'incorrect',
    comments: list => list
};

export const EXPECTED = { 'scorm1.2': SCORM12, scorm2004: SCORM2004 };

/** The interaction records an exam attempt should leave. */
export function examInteractions(format, attempt, outcomes) {
    const { exam, wrongResult } = EXPECTED[format];
    return exam.map((question, index) => ({
        id: `exam_${question.id}_attempt-${attempt}`,
        type: question.type,
        response: question[outcomes[index]],
        result: outcomes[index] === 'right' ? 'correct' : wrongResult
    }));
}
