/**
 * Config panel edits must leave the rest of course-config.js as the author wrote it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { write } from '../../lib/course-writer.js';

let dir;
const file = () => path.join(dir, 'course-config.js');
const read = () => fs.readFileSync(file(), 'utf8');

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-writer-'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const SOURCE = `const shared = { sidebar: { enabled: true } };
const DEBUG = process.env.NOPE_DEBUG === '1';

export const courseConfig = {
    // Course details
    metadata: {
        title: 'Old', // shown in the LMS
        version: "1.0.0"
    },
    debug: DEBUG,
    navigation: { ...shared },
    scoring: null,
    objectives: [
        { id: 'obj-1', description: 'First' }, // keep me
        { id: 'obj-2', description: 'Second' }
    ],
    hooks: {
        calculate(values) { return values.length; }
    },
    structure: [
        {
            type: 'section',
            id: 's1',
            children: [
                // The intro
                { id: 'intro', component: '@slides/intro.js' },
                {
                    id: 'next',
                    component: '@slides/next.js',
                    navigation: {
                        gating: { mode: 'all', conditions: [{ type: 'objectiveStatus', objectiveId: 'obj-1' }] },
                    },
                },
            ]
        }
    ]
};
`;

async function save(target, id, value) {
    expect(await write(dir, target, id, value)).toEqual({ success: true });
    return (await import(`${file()}?t=${Date.now()}-${Math.random()}`)).courseConfig;
}

describe('course writer edits', () => {
    beforeEach(() => fs.writeFileSync(file(), SOURCE));

    it('changes one string and nothing else', async () => {
        await save('config', 'metadata.title', "It's $& new");
        expect(read()).toBe(SOURCE.replace("'Old'", () => "'It\\'s $& new'"));
    });

    it('replaces a null section and keeps method shorthand working', async () => {
        const config = await save('config', 'scoring.type', 'average');
        expect(config.scoring).toEqual({ type: 'average' });
        expect(config.hooks.calculate([1, 2])).toBe(2);
        expect(read()).toContain('debug: DEBUG');
        expect(read()).toContain('// Course details');
    });

    it('rewrites only the property whose value comes from a shared constant', async () => {
        const config = await save('config', 'navigation.sidebar.enabled', false);
        expect(config.navigation.sidebar.enabled).toBe(false);
        expect(read()).toContain('const shared = { sidebar: { enabled: true } };');
        expect(read()).toContain('...shared');
    });

    it('adds and changes slide properties in place', async () => {
        const config = await save('slide', 'intro', { 'engagement.required': true, title: 'Intro' });
        expect(config.structure[0].children[0]).toEqual({
            id: 'intro', component: '@slides/intro.js', engagement: { required: true }, title: 'Intro'
        });
        expect(read()).toContain('// The intro');
        expect(read()).toContain('// keep me');
    });

    it('renames an objective everywhere', async () => {
        await save('rename-objective', 'obj-1', 'goal');
        expect(read()).toBe(SOURCE.replaceAll("'obj-1'", "'goal'"));
    });

    it('adds a gating condition and removes gating', async () => {
        const gating = { mode: 'all', conditions: [{ type: 'objectiveStatus', objectiveId: 'obj-1' }, { type: 'flag', key: 'x', equals: true }] };
        expect((await save('gating', 'next', gating)).structure[0].children[1].navigation.gating).toEqual(gating);
        expect((await save('gating', 'next', null)).structure[0].children[1].navigation).toEqual({});
        expect(read()).toContain('// keep me');
    });

    it('keeps functions the panel could not send', async () => {
        fs.writeFileSync(file(), SOURCE.replace("[{ type: 'objectiveStatus', objectiveId: 'obj-1' }]", "[{ type: 'custom', evaluate: () => 42 }]"));
        const config = await save('gating', 'next', { mode: 'any', conditions: [{ type: 'custom' }, { type: 'stateFlag', key: 'k' }] });
        const { gating } = config.structure[0].children[1].navigation;
        expect(gating.conditions[0].evaluate()).toBe(42);
        expect(gating.conditions).toHaveLength(2);
    });

    it('keeps CRLF line endings', async () => {
        fs.writeFileSync(file(), SOURCE.replace(/\n/g, '\r\n'));
        await save('slide', 'intro', { engagement: { required: true } });
        expect(read().replace(/\r\n/g, '')).not.toContain('\n');
    });

    it('supports a config exported separately', async () => {
        fs.writeFileSync(file(), "const courseConfig = { metadata: { title: 'A' } };\nexport { courseConfig };\nexport default courseConfig;\n");
        expect((await save('config', 'metadata.title', 'B')).metadata.title).toBe('B');
    });
});
