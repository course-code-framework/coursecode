export const slide = {
    render(_root, _context) {
        const container = document.createElement('div');
        container.innerHTML = `
            <h1 data-slide="welcome">Welcome</h1>
            <button type="button" class="btn btn-primary" data-action="provide-feedback" data-testid="feedback">Leave a comment</button>
        `;
        return container;
    }
};
