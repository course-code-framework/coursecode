// @vitest-environment jsdom
/**
 * Every custom file with a schema registers, whatever it is called; the
 * framework's own helper files (index.js, interaction-base.js) don't.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

import * as components from '../../../framework/js/core/component-catalog.js';
import * as interactions from '../../../framework/js/core/interaction-catalog.js';
import * as interactionBase from '../../../framework/js/components/interactions/interaction-base.js';

describe('custom file discovery', () => {
    it.each(['my-base', 'my-index', 'data-base-table'])('registers the component %s.js', (name) => {
        components.registerModules({ [`../../../course/components/${name}.js`]: { schema: { type: name }, init: () => {} } });
        expect(components.isComponentRegistered(name)).toBe(true);
    });

    it.each(['my-base', 'my-interaction-base', 'index'])('registers the interaction %s.js', (name) => {
        interactions.registerModules({
            [`../../../course/interactions/${name}.js`]: { schema: { type: name }, createQuestion: () => {} }
        });
        expect(interactions.isRegistered(name)).toBe(true);
    });

    it('skips an index.js of components', () => {
        components.registerModules({ '../../../course/components/index.js': { schema: { type: 'from-index' }, init: () => {} } });
        expect(components.isComponentRegistered('from-index')).toBe(false);
    });

    it('does not register the framework base file', () => {
        const before = interactions.getRegisteredTypes();
        expect(before).toContain('numeric');
        interactions.registerModules({ '../components/interactions/interaction-base.js': interactionBase });
        expect(interactions.getRegisteredTypes()).toEqual(before);
        expect(before.filter(type => /base|undefined/.test(type) && !type.startsWith('my-'))).toEqual([]);
    });
});
