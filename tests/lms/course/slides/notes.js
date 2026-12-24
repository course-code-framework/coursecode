const { createFillInQuestion } = CourseCode;

/** Free text of any length, to fill suspend_data and to leave half-typed. */
export const slide = {
    render() {
        const container = document.createElement('div');
        container.innerHTML = '<h1>Notes</h1><div data-testid="slide-notes"></div>';
        createFillInQuestion({
            id: 'notes',
            prompt: 'Write your notes.',
            blanks: {
                first: { label: 'First note', correct: 'anything' },
                second: { label: 'Second note', correct: 'anything' }
            }
        }).render(container.querySelector('[data-testid="slide-notes"]'));
        return container;
    }
};
