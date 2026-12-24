export const slide = {
    render() {
        const container = document.createElement('div');
        container.innerHTML = '<h1>Finish</h1><p data-testid="slide-finish">Last slide.</p>';
        return container;
    }
};
