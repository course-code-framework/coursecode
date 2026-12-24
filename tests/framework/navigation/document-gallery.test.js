// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const openLightbox = vi.hoisted(() => vi.fn());
vi.mock('../../../framework/js/components/ui-components/lightbox.js', () => ({ open: openLightbox }));
vi.mock('../../../framework/js/utilities/icons.js', () => ({ iconManager: { getIcon: () => '<svg></svg>' } }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

const items = [
    { src: 'course/assets/docs/a "b".pdf', type: 'pdf', label: 'Q&A <draft> "v2"' },
    { src: 'notes.md', type: 'markdown', label: 'Notes' }
];

async function setup() {
    vi.resetModules();
    document.body.innerHTML = '<aside id="sidebar" class="sidebar"><div id="sidebar-gallery" hidden></div></aside>';
    globalThis.fetch = vi.fn(async url => String(url).endsWith('.json')
        ? { ok: true, json: async () => ({ items }) }
        : { ok: true, text: async () => '# Use <b> & <img src=x onerror=1>' });
    const gallery = await import('../../../framework/js/navigation/document-gallery.js');
    await gallery.init({ navigation: { documentGallery: { enabled: true, allowDownloads: true } } });
}

describe('document gallery', () => {
    beforeEach(setup);

    it('shows labels and paths containing quotes and markup intact', () => {
        const button = document.querySelector('.sidebar-gallery-item');
        expect(button.querySelector('.sidebar-gallery-label').textContent).toBe(items[0].label);
        expect(button.title).toBe(items[0].label);
        button.click();
        expect(openLightbox).toHaveBeenCalledWith(items[0].src, '');
    });

    it('renders the download link outside the open button', () => {
        const link = document.querySelector('.sidebar-gallery-download');
        expect(link.getAttribute('href')).toBe(items[0].src);
        expect(link.closest('button')).toBeNull();
    });

    it('shows markup in a markdown preview as text', async () => {
        document.querySelector('.sidebar-gallery-header').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const preview = document.querySelector('.sidebar-gallery-thumb-md-content');
        expect(preview.querySelector('img')).toBeNull();
        expect(preview.textContent).toContain('Use <b> &');
    });

    it('collapses with the sidebar when motion is reduced and no transition ends', async () => {
        const sidebar = document.getElementById('sidebar');
        document.querySelector('.sidebar-gallery-header').click();
        expect(sidebar.classList.contains('gallery-expanded')).toBe(true);
        sidebar.classList.add('collapsed');
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(sidebar.classList.contains('gallery-expanded')).toBe(false);
    });
});
