import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import JSZip from 'jszip';
import { createProxyPackage } from '../../lib/build-packaging.js';

const temporary = [];
afterEach(() => temporary.splice(0).forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

describe('proxy package', () => {
    it('ships a pipwerks.js that a plain <script> can run', async () => {
        const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coursecode-proxy-package-'));
        temporary.push(rootDir);
        const zipPath = await createProxyPackage({
            rootDir,
            config: { title: 'Course', version: '1.0.0', lmsFormat: 'scorm2004-proxy', externalUrl: 'https://cdn.example.com/course' }
        });
        const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
        expect(await zip.file('proxy.html').async('string')).toContain('<script src="pipwerks.js"></script>');

        const page = vm.createContext({});
        vm.runInContext(await zip.file('pipwerks.js').async('string'), page);
        expect(vm.runInContext('typeof pipwerks.SCORM.init', page)).toBe('function');
    });
});
