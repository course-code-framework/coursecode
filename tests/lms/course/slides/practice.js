const { createMultipleChoiceQuestion } = CourseCode;

export const slide = {
    render() {
        const container = document.createElement('div');
        container.innerHTML = '<h1>Practice</h1><div data-testid="slide-practice"></div>';
        createMultipleChoiceQuestion({
            id: 'practice-planets',
            prompt: 'Which of these are planets?',
            multiple: true,
            choices: [
                { value: 'mars', text: 'Mars', correct: true },
                { value: 'moon', text: 'The Moon' },
                { value: 'venus', text: 'Venus', correct: true }
            ]
        }).render(container.querySelector('[data-testid="slide-practice"]'));
        return container;
    }
};
