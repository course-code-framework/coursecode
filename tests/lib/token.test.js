/**
 * `coursecode token --add` must not silently invalidate a client's token.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { token } from '../../lib/token.js';

let project;
let cwd;
let output;

beforeEach(() => {
    cwd = process.cwd();
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-token-'));
    fs.mkdirSync(path.join(project, 'course'));
    fs.writeFileSync(path.join(project, 'course', 'course-config.js'), 'export const courseConfig = {};\n');
    process.chdir(project);
    output = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
    process.chdir(cwd);
    vi.restoreAllMocks();
    fs.rmSync(project, { recursive: true, force: true });
});

const accessPath = () => path.join(project, '.coursecode', 'access-control.json');
const readClients = () => JSON.parse(fs.readFileSync(accessPath(), 'utf8')).clients;

describe('coursecode token --add', () => {
    it('adds clients next to each other', async () => {
        await token({ add: 'acme' });
        const { acme } = readClients();
        await token({ add: 'globex' });
        expect(readClients()).toEqual({ acme, globex: { token: expect.any(String) } });
    });

    it('refuses to replace an existing token and leaves the file as it was', async () => {
        await token({ add: 'acme' });
        const before = fs.readFileSync(accessPath(), 'utf8');
        await expect(token({ add: 'acme' })).rejects.toThrow(/'acme' already has a token.*--replace/s);
        expect(fs.readFileSync(accessPath(), 'utf8')).toBe(before);
    });

    it('replaces the token on request, keeping other settings and clients', async () => {
        fs.mkdirSync(path.join(project, '.coursecode'));
        fs.writeFileSync(accessPath(), JSON.stringify({ clients: { acme: { token: 'old', note: 'EU' }, globex: { token: 'g' } } }));
        await token({ add: 'acme', replace: true });
        const clients = readClients();
        expect(clients.globex).toEqual({ token: 'g' });
        expect(clients.acme.note).toBe('EU');
        expect(clients.acme.token).not.toBe('old');
        expect(output.mock.calls.join()).toContain("Replaced the token for client 'acme'");
    });

    it('works with --replace for a new client, so scripts can always pass it', async () => {
        await token({ add: 'constructor', replace: true });
        expect(readClients()).toEqual({ constructor: { token: expect.any(String) } });
    });

    it('rejects --replace without a client', async () => {
        await expect(token({ replace: true })).rejects.toThrow('--replace needs --add');
    });
});
