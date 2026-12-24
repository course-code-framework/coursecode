export const slide = {
    render() {
        const container = document.createElement('div');
        container.innerHTML = '<h1>Introduction</h1><p data-testid="slide-intro">First slide.</p>';
        return container;
    }
};
