const { AssessmentManager } = CourseCode;

export const config = {
    id: 'exam',
    title: 'Exam',
    assessmentObjective: 'obj-exam',
    settings: {
        passingScore: 80,
        allowReview: true,
        allowRetake: true
    },
    completionRequirements: {
        requireSubmission: true,
        requirePass: true
    }
};

const questions = [
    {
        type: 'multiple-choice', id: 'capital', weight: 1,
        prompt: 'What is the capital of France?',
        choices: [{ value: 'lyon', text: 'Lyon' }, { value: 'paris', text: 'Paris' }],
        correctAnswer: 'paris'
    },
    {
        type: 'multiple-choice', id: 'primes', weight: 1, multiple: true,
        prompt: 'Which numbers are prime?',
        choices: [
            { value: 'two', text: '2', correct: true },
            { value: 'four', text: '4' },
            { value: 'five', text: '5', correct: true }
        ]
    },
    { type: 'true-false', id: 'sky', weight: 1, prompt: 'The sky is blue.', correctAnswer: true },
    {
        type: 'fill-in', id: 'greeting', weight: 1,
        prompt: 'Name a place that serves coffee.',
        blanks: { word: { label: 'Word', correct: ['café', 'cafe'] } }
    },
    { type: 'numeric', id: 'sum', weight: 1, prompt: 'What is 1.5 + 1?', correctRange: { exact: 2.5 } },
    {
        type: 'matching', id: 'languages', weight: 1,
        prompt: 'Match each language to its use.',
        pairs: [
            { id: 'html', text: 'HTML', match: 'Structure' },
            { id: 'css', text: 'CSS', match: 'Style' }
        ]
    },
    {
        type: 'sequencing', id: 'order', weight: 1,
        prompt: 'Put the steps in order.',
        items: [
            { id: 'plan', text: 'Plan' },
            { id: 'build', text: 'Build' },
            { id: 'ship', text: 'Ship' }
        ],
        correctOrder: ['plan', 'build', 'ship']
    }
];

export const slide = {
    assessmentId: config.id,
    render(_root, context) {
        const container = document.createElement('div');
        container.innerHTML = '<div id="exam-container"></div>';
        AssessmentManager.createAssessment({ ...config, questions })
            .render(container.querySelector('#exam-container'), context);
        return container;
    }
};
