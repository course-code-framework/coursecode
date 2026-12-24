const { objectiveManager } = CourseCode;

export const slide = {
    render(_root, _context) {
        const container = document.createElement('div');
        container.innerHTML = `
            <h1 data-slide="lab">Lab</h1>
            <button type="button" class="btn btn-primary" data-testid="lab-zero">Hand in an empty lab (0%)</button>
        `;
        container.querySelector('[data-testid="lab-zero"]').addEventListener('click', () => objectiveManager.setScore('lab', 0));
        return container;
    }
};
