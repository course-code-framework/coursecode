import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { serveFile } from '../../lib/project-utils.js';

let dir;
let server;
let url;

beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-serve-'));
    const file = path.join(dir, 'clip.mp4');
    fs.writeFileSync(file, '0123456789');
    server = http.createServer((_req, res) => serveFile(file, res));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${server.address().port}/`;
});

afterAll(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(dir, { recursive: true, force: true });
});

const get = range => fetch(url, range ? { headers: { Range: range } } : {});

describe('serveFile byte ranges (media seeking in preview)', () => {
    it.each([
        ['bytes=2-4', '234', 'bytes 2-4/10'],
        ['bytes=7-', '789', 'bytes 7-9/10'],
        ['bytes=-2', '89', 'bytes 8-9/10'],
        ['bytes=5-99', '56789', 'bytes 5-9/10']
    ])('serves %s', async (range, body, contentRange) => {
        const res = await get(range);
        expect(res.status).toBe(206);
        expect(res.headers.get('content-range')).toBe(contentRange);
        expect(await res.text()).toBe(body);
    });

    it('serves the whole file without a range and rejects impossible ones', async () => {
        const full = await get();
        expect(full.status).toBe(200);
        expect(await full.text()).toBe('0123456789');
        expect((await get('bytes=10-')).status).toBe(416);
    });
});
