const { AssessmentManager } = CourseCode;

export const config = {
    id: 'exam',
    title: 'Exam',
    settings: { passingScore: 60, allowRetake: true, attemptsBeforeRestart: 3, randomizeQuestions: false, randomizeOnRetake: false },
    completionRequirements: { requireSubmission: true, requirePass: true, blockNavigation: false }
};

const questions = [
    {
        type: 'multiple-choice', id: 'q-choice', weight: 1, prompt: 'Two plus two?',
        choices: [{ value: 'four', text: 'Four' }, { value: 'five', text: 'Five' }], correctAnswer: 'four'
    },
    { type: 'true-false', id: 'q-truefalse', weight: 1, prompt: 'Water is wet.', correctAnswer: true },
    { type: 'fill-in', id: 'q-fillin', weight: 1, prompt: 'Color of a clear daytime sky', blanks: [{ label: 'Color', correct: 'blue' }] },
    { type: 'numeric', id: 'q-numeric', weight: 1, prompt: 'Days in a week', correctRange: { exact: 7 } },
    {
        type: 'matching', id: 'q-matching', weight: 1, prompt: 'Match the animals',
        pairs: [{ id: 'dog', text: 'Dog', match: 'Barks' }, { id: 'cat', text: 'Cat', match: 'Meows' }]
    }
];

export const slide = {
    assessmentId: config.id,
    render(_root, context = {}) {
        const container = document.createElement('div');
        container.innerHTML = '<div data-slide="exam"></div><div id="exam"></div>';
        AssessmentManager.createAssessment({ ...config, questions }).render(container.querySelector('#exam'), context);
        return container;
    }
};
