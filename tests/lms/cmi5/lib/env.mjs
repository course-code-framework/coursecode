/** Addresses and keys of the services. They match services/docker-compose.yml. */
const env = process.env;

/** One name for the player, resolved by the containers and (see browser.mjs) the browser. */
export const PLAYER_HOST = 'lms.test';
export const PLAYER_ORIGIN = `http://${PLAYER_HOST}:3398`;

/** The same services as Node reaches them. */
export const EDGE_URL = env.CMI5_EDGE_URL || 'http://127.0.0.1:3398';
export const GATE_URL = env.CMI5_GATE_URL || 'http://127.0.0.1:3399';
export const LRS_URL = env.CMI5_LRS_URL || 'http://127.0.0.1:8080/xapi';

export const basicAuth = (user, password) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
export const PLAYER_AUTH = basicAuth('player-key', 'player-secret');
export const LRS_AUTH = basicAuth('lrs-key', 'lrs-secret');

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Polls until check() returns something truthy, and returns it. */
export async function until(check, what, { timeout = 15000, interval = 100 } = {}) {
    const deadline = Date.now() + timeout;
    let lastError;
    for (;;) {
        try {
            const value = await check();
            if (value) return value;
            lastError = null;
        } catch (error) {
            lastError = error;
        }
        if (Date.now() > deadline) {
            throw new Error(`Timed out after ${timeout} ms waiting for ${what}${lastError ? `: ${lastError.message}` : ''}`);
        }
        await sleep(interval);
    }
}

export async function request(url, { method = 'GET', headers = {}, body } = {}) {
    const response = await fetch(url, { method, headers, body });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${url} answered ${response.status}: ${text.slice(0, 1000)}`);
    return text ? JSON.parse(text) : null;
}
