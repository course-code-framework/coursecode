import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const realFetch = globalThis.fetch;

function mockCloudFetchSequence(responses) {
  const fetchMock = vi.fn();
  for (const response of responses) {
    fetchMock.mockResolvedValueOnce({
      ok: response.ok,
      status: response.status,
      text: async () => JSON.stringify(response.body),
    });
  }
  globalThis.fetch = fetchMock;
  return fetchMock;
}

function mockOsHome(tempHome) {
  vi.doMock('os', async () => {
    const actual = await vi.importActual('os');
    return {
      ...actual,
      default: {
        ...actual.default,
        homedir: () => tempHome,
      },
      homedir: () => tempHome,
    };
  });
}

function writeCredentials(tempHome, token = 'token-abc') {
  fs.mkdirSync(path.join(tempHome, '.coursecode'), { recursive: true });
  fs.writeFileSync(
    path.join(tempHome, '.coursecode', 'credentials.json'),
    JSON.stringify({ token }, null, 2)
  );
}

function writeCloudBinding(tempProject, { slug = 'project-bound-slug', orgId = 'org-123', cloudId = 'course-123' } = {}) {
  fs.mkdirSync(path.join(tempProject, '.coursecode'), { recursive: true });
  fs.writeFileSync(
    path.join(tempProject, '.coursecode', 'project.json'),
    JSON.stringify({ slug, orgId, courseId: cloudId }, null, 2)
  );
  fs.writeFileSync(
    path.join(tempProject, '.coursecoderc.json'),
    JSON.stringify({ orgId, cloudId }, null, 2)
  );
}

describe('cloud auth and binding regression guards', () => {
  let originalCwd;
  let tempHome;
  let tempProject;

  beforeEach(() => {
    originalCwd = process.cwd();
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-home-'));
    tempProject = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-proj-'));
    process.chdir(tempProject);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('login writes global credentials and does not create project auth cache', async () => {
    vi.resetModules();
    mockOsHome(tempHome);

    mockCloudFetchSequence([
      {
        ok: true,
        status: 200,
        body: {
          deviceCode: 'a'.repeat(64),
          userCode: 'ABCD-EFGH',
          verificationUri: 'https://coursecodecloud.com/activate',
          expiresIn: 60,
          interval: 0.001,
        },
      },
      {
        ok: true,
        status: 200,
        body: { token: 'token-global-123' },
      },
      {
        ok: true,
        status: 200,
        body: { email: 'test@example.com', full_name: 'Test User' },
      },
    ]);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cloud = await import('../../lib/cloud.js');
    await cloud.login({ json: true });

    const credentialsPath = path.join(tempHome, '.coursecode', 'credentials.json');
    const credentials = JSON.parse(fs.readFileSync(credentialsPath, 'utf-8'));

    expect(credentials.token).toBe('token-global-123');
    expect(fs.existsSync(path.join(tempProject, '.coursecode', 'project.json'))).toBe(false);
    expect(stdoutSpy).toHaveBeenCalled();
  });

  /**
   * Real HTTP server standing in for Cloud. `poll(n, req, res)` answers the nth
   * status check of the login.
   */
  async function withFakeCloud({ poll, legacy = false, expiresIn = 60 }, run) {
    let polls = 0;
    const server = http.createServer((req, res) => {
      const reply = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.url === '/api/auth/device' && req.method === 'POST') {
        if (legacy) return reply(404, { error: 'Not found' });
        return reply(200, {
          deviceCode: 'b'.repeat(64), userCode: 'ABCD-EFGH',
          verificationUri: 'http://localhost/activate', expiresIn, interval: 0.001,
        });
      }
      if (req.url === '/api/auth/connect' && req.method === 'POST') return reply(200, { success: true });
      if (req.url.startsWith('/api/auth/')) return poll(++polls, req, res, reply);
      return reply(200, { email: 'test@example.com' });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    vi.resetModules();
    mockOsHome(tempHome);
    // Real network requests, sent to the fake server instead of the live service
    const base = `http://127.0.0.1:${server.address().port}`;
    vi.stubGlobal('fetch', (url, options) => realFetch(String(url).replace(/^https?:\/\/[^/]+/, base), options));
    const written = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(text => { written.push(String(text)); return true; });
    vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`process.exit(${code})`); });
    try {
      const cloud = await import('../../lib/cloud.js');
      await run({ cloud, polls: () => polls, output: () => written.join('') });
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }

  const readToken = () => JSON.parse(
    fs.readFileSync(path.join(tempHome, '.coursecode', 'credentials.json'), 'utf-8')
  ).token;

  it('login keeps polling through dropped connections, server errors and proxy pages', async () => {
    await withFakeCloud({
      poll: (n, req, res, reply) => {
        if (n === 1) return req.socket.destroy();
        if (n === 2) return reply(503, { error: 'Unavailable' });
        if (n === 3) {
          res.writeHead(502, { 'Content-Type': 'text/html' });
          return res.end('<!DOCTYPE html><title>Bad gateway</title>');
        }
        if (n === 4) return reply(429, { error: 'Slow down' });
        if (n === 5) { res.writeHead(200); return res.end('<html>captive portal</html>'); }
        if (n === 6) {
          // Connection lost halfway through the answer
          res.writeHead(200, { 'Content-Length': '500' });
          res.write('{"tok');
          return setTimeout(() => req.socket.destroy(), 5);
        }
        if (n === 7) return reply(200, { pending: true });
        return reply(200, { token: 'token-after-outage' });
      }
    }, async ({ cloud, polls }) => {
      await cloud.login({ json: true });
      expect(polls()).toBe(8);
      expect(readToken()).toBe('token-after-outage');
    });
  });

  it.each([
    [400, { error: 'Denied' }, 'Denied'],
    [404, { error: 'Not found' }, 'Not found'],
    [410, { error: 'Expired' }, 'expired'],
  ])('login stops at once when Cloud answers %i', async (status, body, expected) => {
    await withFakeCloud({
      poll: (n, req, res, reply) => reply(status, body)
    }, async ({ cloud, polls, output }) => {
      await expect(cloud.login({ json: true })).rejects.toThrow('process.exit(1)');
      expect(polls()).toBe(1);
      expect(output()).toContain(JSON.stringify({ type: 'error', error: expected }));
      expect(fs.existsSync(path.join(tempHome, '.coursecode', 'credentials.json'))).toBe(false);
    });
  });

  it('login gives up when the code runs out while Cloud is unreachable, and says why', async () => {
    await withFakeCloud({
      expiresIn: 0.2,
      poll: (n, req) => req.socket.destroy()
    }, async ({ cloud, polls }) => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'log').mockImplementation(() => {});
      await expect(cloud.login()).rejects.toThrow('process.exit(1)');
      expect(polls()).toBeGreaterThan(1);
      expect(errors.mock.calls.flat().join('\n')).toMatch(/timed out: could not connect to /);
    });
  });

  it('legacy login stops polling as soon as the user clicks Deny', async () => {
    vi.resetModules();
    mockOsHome(tempHome);
    vi.doMock('child_process', async () => {
      const actual = await vi.importActual('child_process');
      const execFile = vi.fn(() => ({ on: vi.fn() }));
      return { ...actual, default: { ...actual.default, execFile }, execFile };
    });

    const fetchMock = mockCloudFetchSequence([
      // No device-code endpoint → legacy nonce flow
      { ok: false, status: 404, body: { error: 'Not found' } },
      { ok: true, status: 200, body: { ok: true } },
      { ok: false, status: 400, body: { error: 'Denied' } },
    ]);

    vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`);
    });

    const cloud = await import('../../lib/cloud.js');
    await expect(cloud.login()).rejects.toThrow('process.exit(1)');

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(errorSpy.mock.calls.flat().join(' ')).toContain('denied in the browser');
    expect(fs.existsSync(path.join(tempHome, '.coursecode', 'credentials.json'))).toBe(false);
  }, 10_000);

  it('status resolves slug from local project config and keeps org query behavior', async () => {
    fs.mkdirSync(path.join(tempProject, '.coursecode'), { recursive: true });
    fs.writeFileSync(
      path.join(tempProject, '.coursecode', 'project.json'),
      JSON.stringify({ slug: 'project-bound-slug' }, null, 2)
    );
    fs.writeFileSync(
      path.join(tempProject, '.coursecoderc.json'),
      JSON.stringify({ orgId: 'org-123' }, null, 2)
    );

    vi.resetModules();
    mockOsHome(tempHome);
    writeCredentials(tempHome);

    const fetchMock = mockCloudFetchSequence([
      {
        ok: true,
        status: 200,
        body: {
          slug: 'project-bound-slug',
          name: 'Demo Course',
          orgName: 'Org Name',
          source_type: 'upload',
          lastDeploy: null,
        },
      },
    ]);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cloud = await import('../../lib/cloud.js');
    await cloud.status({ json: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/cli/courses/project-bound-slug/status?orgId=org-123');
    expect(stdoutSpy).toHaveBeenCalled();
  });

  it('status --json surfaces stale binding details without clearing by default', async () => {
    writeCloudBinding(tempProject);

    vi.resetModules();
    mockOsHome(tempHome);
    writeCredentials(tempHome);

    const fetchMock = mockCloudFetchSequence([
      {
        ok: false,
        status: 404,
        body: { error: 'Not found' },
      },
    ]);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cloud = await import('../../lib/cloud.js');
    await cloud.status({ json: true });

    const payload = JSON.parse(stdoutSpy.mock.calls[0][0]);
    expect(payload.errorCode).toBe('stale_cloud_binding');
    expect(payload.bindingCleared).toBe(false);
    expect(payload.repairFlag).toBe('--repair-binding');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const rc = JSON.parse(fs.readFileSync(path.join(tempProject, '.coursecoderc.json'), 'utf-8'));
    const projectConfig = JSON.parse(fs.readFileSync(path.join(tempProject, '.coursecode', 'project.json'), 'utf-8'));
    expect(rc.cloudId).toBe('course-123');
    expect(projectConfig.courseId).toBe('course-123');
  });

  it('status --json --repair-binding clears stale binding and reports undeployed state', async () => {
    writeCloudBinding(tempProject);

    vi.resetModules();
    mockOsHome(tempHome);
    writeCredentials(tempHome);

    mockCloudFetchSequence([
      {
        ok: false,
        status: 404,
        body: { error: 'Not found' },
      },
    ]);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cloud = await import('../../lib/cloud.js');
    await cloud.status({ json: true, repairBinding: true });

    const payload = JSON.parse(stdoutSpy.mock.calls[0][0]);
    expect(payload.success).toBe(true);
    expect(payload.bindingCleared).toBe(true);
    expect(payload.deployed).toBe(false);

    const rc = JSON.parse(fs.readFileSync(path.join(tempProject, '.coursecoderc.json'), 'utf-8'));
    const projectConfig = JSON.parse(fs.readFileSync(path.join(tempProject, '.coursecode', 'project.json'), 'utf-8'));
    expect(rc.cloudId).toBeUndefined();
    expect(rc.orgId).toBeUndefined();
    expect(projectConfig.courseId).toBeUndefined();
    expect(projectConfig.orgId).toBeUndefined();
    expect(projectConfig.slug).toBe('project-bound-slug');
  });

  it('delete --json treats a missing remote course as already deleted', async () => {
    writeCloudBinding(tempProject);

    vi.resetModules();
    mockOsHome(tempHome);
    writeCredentials(tempHome);

    mockCloudFetchSequence([
      {
        ok: false,
        status: 404,
        body: { error: 'Not found' },
      },
    ]);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cloud = await import('../../lib/cloud.js');
    await cloud.deleteCourse({ json: true, force: true });

    const payload = JSON.parse(stdoutSpy.mock.calls[0][0]);
    expect(payload.success).toBe(true);
    expect(payload.alreadyDeleted).toBe(true);
    expect(payload.bindingCleared).toBe(false);
  });

  it('deploy --json fails fast on stale binding unless repair is explicitly requested', async () => {
    writeCloudBinding(tempProject);

    vi.resetModules();
    mockOsHome(tempHome);
    vi.doMock('../../lib/project-utils.js', () => ({
      validateProject: () => {},
    }));
    writeCredentials(tempHome);

    mockCloudFetchSequence([
      {
        ok: false,
        status: 404,
        body: { error: 'Not found' },
      },
    ]);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const stderrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitError = new Error('process.exit');
    vi.spyOn(process, 'exit').mockImplementation(() => { throw exitError; });

    const cloud = await import('../../lib/cloud.js');
    await expect(cloud.deploy({ json: true })).rejects.toBe(exitError);

    const payload = JSON.parse(stdoutSpy.mock.calls[0][0]);
    expect(payload.errorCode).toBe('stale_cloud_binding');
    expect(payload.bindingCleared).toBe(false);
    expect(stderrSpy).toHaveBeenCalled();
  });
  it('deploy --json blocks production deploy for github-linked courses', async () => {
    // Write binding with sourceType: 'github'
    fs.mkdirSync(path.join(tempProject, '.coursecode'), { recursive: true });
    fs.writeFileSync(
      path.join(tempProject, '.coursecode', 'project.json'),
      JSON.stringify({ slug: 'github-course', orgId: 'org-123', courseId: 'course-123' }, null, 2)
    );
    fs.writeFileSync(
      path.join(tempProject, '.coursecoderc.json'),
      JSON.stringify({ cloudId: 'course-123', orgId: 'org-123', sourceType: 'github', githubRepo: 'owner/repo' }, null, 2)
    );

    vi.resetModules();
    mockOsHome(tempHome);
    vi.doMock('../../lib/project-utils.js', () => ({
      validateProject: () => {},
    }));
    writeCredentials(tempHome);

    // Status preflight succeeds (course exists)
    const fetchMock = mockCloudFetchSequence([
      { ok: true, status: 200, body: { slug: 'github-course', source_type: 'coursecode', github_repo: 'owner/repo' } },
    ]);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitError = new Error('process.exit');
    vi.spyOn(process, 'exit').mockImplementation(() => { throw exitError; });

    const cloud = await import('../../lib/cloud.js');
    await expect(cloud.deploy({ json: true })).rejects.toBe(exitError);

    const payload = JSON.parse(stdoutSpy.mock.calls[0][0]);
    expect(payload.errorCode).toBe('github_source_blocked');
    expect(payload.githubRepo).toBe('owner/repo');

    // Only the status preflight call — no build/upload calls
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('deploy discovers a cloud-side github link and blocks before building', async () => {
    fs.mkdirSync(path.join(tempProject, '.coursecode'), { recursive: true });
    fs.writeFileSync(
      path.join(tempProject, '.coursecode', 'project.json'),
      JSON.stringify({ slug: 'github-course', orgId: 'org-123', courseId: 'course-123' }, null, 2)
    );
    fs.writeFileSync(
      path.join(tempProject, '.coursecoderc.json'),
      JSON.stringify({ cloudId: 'course-123', orgId: 'org-123' }, null, 2)
    );

    vi.resetModules();
    mockOsHome(tempHome);
    vi.doMock('../../lib/project-utils.js', () => ({
      validateProject: () => {},
    }));
    writeCredentials(tempHome);

    const fetchMock = mockCloudFetchSequence([
      {
        ok: true,
        status: 200,
        body: {
          slug: 'github-course',
          source_type: 'coursecode',
          github_repo: 'owner/repo',
        },
      },
    ]);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitError = new Error('process.exit');
    vi.spyOn(process, 'exit').mockImplementation(() => { throw exitError; });

    const cloud = await import('../../lib/cloud.js');
    await expect(cloud.deploy({ json: true })).rejects.toBe(exitError);

    const payload = JSON.parse(stdoutSpy.mock.calls[0][0]);
    expect(payload.errorCode).toBe('github_source_blocked');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const rc = JSON.parse(fs.readFileSync(path.join(tempProject, '.coursecoderc.json'), 'utf-8'));
    expect(rc.sourceType).toBe('github');
    expect(rc.githubRepo).toBe('owner/repo');
  });

  it('deploy --json --preview bypasses github guard', async () => {
    // Write binding with sourceType: 'github'
    fs.mkdirSync(path.join(tempProject, '.coursecode'), { recursive: true });
    fs.writeFileSync(
      path.join(tempProject, '.coursecode', 'project.json'),
      JSON.stringify({ slug: 'github-course', orgId: 'org-123', courseId: 'course-123' }, null, 2)
    );
    fs.writeFileSync(
      path.join(tempProject, '.coursecoderc.json'),
      JSON.stringify({ cloudId: 'course-123', orgId: 'org-123', sourceType: 'github', githubRepo: 'owner/repo' }, null, 2)
    );

    vi.resetModules();
    mockOsHome(tempHome);
    vi.doMock('../../lib/project-utils.js', () => ({
      validateProject: () => {},
    }));
    // Mock build to fail with a known error (proves the guard was bypassed)
    vi.doMock('../../lib/build.js', () => ({
      build: () => { throw new Error('build-reached'); },
    }));
    writeCredentials(tempHome);

    // Status preflight succeeds
    mockCloudFetchSequence([
      { ok: true, status: 200, body: { slug: 'github-course', source_type: 'coursecode', github_repo: 'owner/repo' } },
    ]);

    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const cloud = await import('../../lib/cloud.js');
    // Expect it to reach the build step (not blocked by guard)
    await expect(cloud.deploy({ json: true, preview: true })).rejects.toThrow('build-reached');
  });
  it('status --json reconciles local sourceType when github link is removed on cloud', async () => {
    // Local config says github-linked
    fs.mkdirSync(path.join(tempProject, '.coursecode'), { recursive: true });
    fs.writeFileSync(
      path.join(tempProject, '.coursecode', 'project.json'),
      JSON.stringify({ slug: 'unlinked-course', orgId: 'org-123' }, null, 2)
    );
    fs.writeFileSync(
      path.join(tempProject, '.coursecoderc.json'),
      JSON.stringify({ cloudId: 'course-123', orgId: 'org-123', sourceType: 'github', githubRepo: 'owner/repo' }, null, 2)
    );

    vi.resetModules();
    mockOsHome(tempHome);
    writeCredentials(tempHome);

    // Server says source_type is no longer github
    mockCloudFetchSequence([
      {
        ok: true,
        status: 200,
        body: {
          slug: 'unlinked-course',
          name: 'Demo Course',
          orgName: 'Org',
          source_type: 'upload',
        },
      },
    ]);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cloud = await import('../../lib/cloud.js');
    await cloud.status({ json: true });

    // Verify rc was cleaned up
    const rc = JSON.parse(fs.readFileSync(path.join(tempProject, '.coursecoderc.json'), 'utf-8'));
    expect(rc.sourceType).toBeUndefined();
    expect(rc.githubRepo).toBeUndefined();
    expect(rc.cloudId).toBe('course-123'); // other fields preserved
    expect(stdoutSpy).toHaveBeenCalled();
  });
  it('status --json reconciles local sourceType when github link is added on cloud', async () => {
    fs.mkdirSync(path.join(tempProject, '.coursecode'), { recursive: true });
    fs.writeFileSync(
      path.join(tempProject, '.coursecode', 'project.json'),
      JSON.stringify({ slug: 'linked-course', orgId: 'org-123' }, null, 2)
    );
    fs.writeFileSync(
      path.join(tempProject, '.coursecoderc.json'),
      JSON.stringify({ cloudId: 'course-123', orgId: 'org-123' }, null, 2)
    );

    vi.resetModules();
    mockOsHome(tempHome);
    writeCredentials(tempHome);

    mockCloudFetchSequence([
      {
        ok: true,
        status: 200,
        body: {
          slug: 'linked-course',
          name: 'Demo Course',
          orgName: 'Org',
          source_type: 'coursecode',
          github_repo: 'owner/repo',
        },
      },
    ]);

    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cloud = await import('../../lib/cloud.js');
    await cloud.status({ json: true });

    const rc = JSON.parse(fs.readFileSync(path.join(tempProject, '.coursecoderc.json'), 'utf-8'));
    expect(rc.sourceType).toBe('github');
    expect(rc.githubRepo).toBe('owner/repo');
    expect(rc.cloudId).toBe('course-123');
    expect(stdoutSpy).toHaveBeenCalled();
  });
  it('deploy reconciles sourceType from preflight and proceeds when github link was removed', async () => {
    // Local config says github-linked
    fs.mkdirSync(path.join(tempProject, '.coursecode'), { recursive: true });
    fs.writeFileSync(
      path.join(tempProject, '.coursecode', 'project.json'),
      JSON.stringify({ slug: 'unlinked-course', orgId: 'org-123', courseId: 'course-123' }, null, 2)
    );
    fs.writeFileSync(
      path.join(tempProject, '.coursecoderc.json'),
      JSON.stringify({ cloudId: 'course-123', orgId: 'org-123', sourceType: 'github', githubRepo: 'owner/repo' }, null, 2)
    );

    vi.resetModules();
    mockOsHome(tempHome);
    vi.doMock('../../lib/project-utils.js', () => ({
      validateProject: () => {},
    }));
    vi.doMock('../../lib/build.js', () => ({
      build: () => { throw new Error('build-reached'); },
    }));
    writeCredentials(tempHome);

    // Preflight returns source_type: 'upload' (no longer github)
    mockCloudFetchSequence([
      {
        ok: true,
        status: 200,
        body: { slug: 'unlinked-course', source_type: 'upload' },
      },
    ]);

    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const cloud = await import('../../lib/cloud.js');
    // Should reconcile, bypass guard, and reach build
    await expect(cloud.deploy({ json: true })).rejects.toThrow('build-reached');

    // Verify rc was cleaned up
    const rc = JSON.parse(fs.readFileSync(path.join(tempProject, '.coursecoderc.json'), 'utf-8'));
    expect(rc.sourceType).toBeUndefined();
    expect(rc.githubRepo).toBeUndefined();
    expect(rc.cloudId).toBe('course-123');
  });
});
