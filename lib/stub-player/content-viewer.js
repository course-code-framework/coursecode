/**
 * stub-player/content-viewer.js - Content viewer panel component
 * 
 * Generates the content viewer panel HTML and handles client-side interactions.
 */

/**
 * Generate content viewer panel HTML
 * @param {Object} options
 * @param {boolean} options.isLive - Whether this is live mode (shows refresh button)
 * Note: Content is populated dynamically by JS, this just creates the container
 */
export function generateContentViewer({ isLive }) {
    return `
    <div id="stub-player-content-panel">
        <div id="stub-player-content-resize-handle"></div>
        <div id="stub-player-content-panel-header">
            <h3>📄 Course Review</h3>
            <div class="header-buttons">
                <label class="checkbox-label" title="Show narration text">
                    <input type="checkbox" id="stub-player-show-narration" checked> Narration
                </label>
                ${isLive ? '<button id="stub-player-content-refresh" title="Refresh content from source">🔄 Refresh</button>' : ''}
                <button id="stub-player-content-print" title="Print content">🖨️ Print</button>
                <button id="stub-player-content-new-window" title="Open in new window">↗ New Window</button>
                <button id="stub-player-content-panel-close">Close</button>
            </div>
        </div>
        <div id="stub-player-content-body">
            <div class="content-loading">Loading content...</div>
        </div>
    </div>
    `;
}

/**
 * Initialize Content Viewer Handlers
 */
export function createContentViewerHandlers(context) {
    // isLive comes from context when passed by app.js (detected from window.location)

    // Panel elements
    const contentPanel = document.getElementById('stub-player-content-panel');
    const contentBody = document.getElementById('stub-player-content-body');
    const closeBtn = document.getElementById('stub-player-content-panel-close');
    const refreshBtn = document.getElementById('stub-player-content-refresh');
    const printBtn = document.getElementById('stub-player-content-print');
    const newWindowBtn = document.getElementById('stub-player-content-new-window');
    const showNarrationCheck = document.getElementById('stub-player-show-narration');
    const resizeHandle = document.getElementById('stub-player-content-resize-handle');

    // Close handler
    if (closeBtn) {
        closeBtn.addEventListener('click', () => {
            contentPanel.classList.remove('visible');
        });
    }

    // Refresh handler
    if (refreshBtn) {
        refreshBtn.addEventListener('click', () => {
            loadContent();
        });
    }

    // The player's stylesheet, scoped to these ids, is the only one a static export has
    function openContentWindow({ print = false } = {}) {
        const win = window.open('', '_blank');
        if (!win) return;
        const styles = document.querySelector('style')?.textContent || '';
        win.document.write(`<!DOCTYPE html>
            <html lang="en">
                <head>
                    <meta charset="UTF-8">
                    <title>Course Content Review</title>
                    <style>${styles}</style>
                    <style>
                        html, body { height: auto; overflow: auto; background: #fff; }
                        #stub-player-content-body { max-width: 900px; margin: 0 auto; padding: 20px; overflow: visible; }
                    </style>
                </head>
                <body>
                    <div id="stub-player-content-body" class="${contentBody.className}">${contentBody.innerHTML}</div>
                </body>
            </html>
        `);
        win.document.close();
        if (print) {
            win.focus();
            win.print();
            win.close();
        }
    }

    // Print handler
    if (printBtn) {
        printBtn.addEventListener('click', () => openContentWindow({ print: true }));
    }

    // New Window handler (only the live preview server has the content page)
    if (newWindowBtn) {
        newWindowBtn.addEventListener('click', () => {
            if (context.isLive) window.open('/__content-view', '_blank');
            else openContentWindow();
        });
    }

    // Narration toggle
    if (showNarrationCheck) {
        showNarrationCheck.addEventListener('change', (e) => {
            if (contentBody) {
                contentBody.classList.toggle('hide-narration', !e.target.checked);
            }
        });
    }

    // Resize Handler
    if (resizeHandle) {
        let startX, startWidth;

        resizeHandle.addEventListener('mousedown', (e) => {
            startX = e.clientX;
            startWidth = parseInt(document.defaultView.getComputedStyle(contentPanel).width, 10);
            document.documentElement.addEventListener('mousemove', doDrag, false);
            document.documentElement.addEventListener('mouseup', stopDrag, false);
            e.preventDefault();
        });

        function doDrag(e) {
            const width = startWidth - (e.clientX - startX); // Dragging left increases width
            if (width > 300 && width < window.innerWidth - 100) {
                contentPanel.style.width = width + 'px';
            }
        }

        function stopDrag() {
            document.documentElement.removeEventListener('mousemove', doDrag, false);
            document.documentElement.removeEventListener('mouseup', stopDrag, false);
        }
    }

    // Core load function
    async function loadContent() {
        if (!contentBody) return;

        // Use preloaded content if available (for static exports)
        if (context.initialContent) {
            contentBody.innerHTML = context.initialContent;
            return;
        }

        const showNarration = showNarrationCheck ? showNarrationCheck.checked : true;

        contentBody.innerHTML = '<div class="content-loading">Loading content...</div>';

        try {
            const response = await fetch('/__content?includeNarration=' + showNarration);
            if (response.ok) {
                const html = await response.text();
                contentBody.innerHTML = html;
                // Re-apply narration visibility class
                contentBody.classList.toggle('hide-narration', !showNarration);
            } else {
                contentBody.innerHTML = '<div class="content-error">Failed to load content</div>';
            }
        } catch (err) {
            contentBody.innerHTML = '<div class="content-error">Error: ' + err.message + '</div>';
        }
    }

    return {
        loadContent
    };
}
