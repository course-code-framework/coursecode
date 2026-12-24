const { createMultipleChoiceQuestion, createFillInQuestion } = CourseCode;

export const slide = {
    render() {
        const container = document.createElement('div');
        container.innerHTML = '<h1 data-slide="practice">Practice</h1><div id="choice"></div><div id="typed"></div>';
        createMultipleChoiceQuestion({
            id: 'practice-choice',
            prompt: 'Which one is a fruit?',
            choices: [
                { value: 'apple', text: 'Apple' },
                { value: 'brick', text: 'Brick' }
            ],
            correctAnswer: 'apple'
        }).render(container.querySelector('#choice'));
        createFillInQuestion({
            id: 'practice-typed',
            prompt: 'Name the capital of France',
            blanks: [{ label: 'Capital', correct: 'Paris' }]
        }).render(container.querySelector('#typed'));
        return container;
    }
};
