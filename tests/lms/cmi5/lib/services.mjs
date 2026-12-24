/**
 * Starts and stops the services: node tests/lms/cmi5/lib/services.mjs up|down|logs <file>
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EDGE_URL, GATE_URL, LRS_AUTH, PLAYER_AUTH, request, until } from './env.mjs';

const COMPOSE_FILE = fileURLToPath(new URL('../services/docker-compose.yml', import.meta.url));

function compose(args, options = {}) {
    const result = spawnSync('docker', ['compose', '-f', COMPOSE_FILE, ...args], { stdio: 'inherit', ...options });
    if (result.status !== 0) throw new Error(`docker compose ${args.join(' ')} failed`);
    return result.stdout;
}

async function waitUntilReady() {
    // Through the gate and the edge, so the whole path is known to work
    await until(() => request(`${GATE_URL}/xapi/statements?limit=1`, {
        headers: { authorization: LRS_AUTH, 'x-experience-api-version': '1.0.3' }
    }), 'the LRS', { timeout: 120000, interval: 500 });
    await until(async () => (await fetch(`${EDGE_URL}/api/v1/auth`, {
        method: 'POST',
        headers: { authorization: PLAYER_AUTH, 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: 0, audience: 'ready' })
    })).status === 404, 'the CATAPULT player', { timeout: 120000, interval: 500 });
}

const [, , command, file] = process.argv;
if (command === 'up') {
    compose(['up', '--detach', '--quiet-pull']);
    await waitUntilReady();
    console.log('Services are ready');
} else if (command === 'down') {
    compose(['down', '--volumes']);
} else if (command === 'logs') {
    fs.writeFileSync(file, compose(['logs', '--no-color', '--timestamps'], { stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 28 }));
} else {
    throw new Error('Use: services.mjs up|down|logs <file>');
}
