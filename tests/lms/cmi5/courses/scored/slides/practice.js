const { createMultipleChoiceQuestion, createFillInQuestion } = CourseCode;

const choice = createMultipleChoiceQuestion({
    id: 'practice-choice',
    prompt: 'Which one is a fruit?',
    choices: [
        { value: 'apple', text: 'Apple' },
        { value: 'brick', text: 'Brick' }
    ],
    correctAnswer: 'apple'
});

const typed = createFillInQuestion({
    id: 'practice-typed',
    prompt: 'Name the capital of France',
    blanks: [{ label: 'Capital', correct: 'Paris' }]
});

export const slide = {
    async render(_root, _context) {
        const container = document.createElement('div');
        container.innerHTML = '<h1 data-slide="practice">Practice</h1><div id="choice"></div><div id="typed"></div>';
        await choice.render(container.querySelector('#choice'));
        await typed.render(container.querySelector('#typed'));
        return container;
    }
};
