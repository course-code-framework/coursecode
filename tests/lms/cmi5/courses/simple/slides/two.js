export const slide = {
    render(_root, _context) {
        const container = document.createElement('div');
        container.innerHTML = '<h1 data-slide="two">Slide two</h1><p>Text.</p>';
        return container;
    }
};
