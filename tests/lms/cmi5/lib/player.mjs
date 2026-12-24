/** The CATAPULT player's REST API: import a package, launch it, read its records. */
import { EDGE_URL, PLAYER_AUTH, PLAYER_ORIGIN, request } from './env.mjs';

const API = `${EDGE_URL}/api/v1`;
const JSON_TYPE = { 'content-type': 'application/json' };

/** Creates a tenant and returns the token for all other calls. */
export async function createTenant() {
    const headers = { ...JSON_TYPE, authorization: PLAYER_AUTH };
    const tenant = await request(`${API}/tenant`, {
        method: 'POST', headers, body: JSON.stringify({ code: `coursecode-${Date.now()}-${Math.random()}` })
    });
    const { token } = await request(`${API}/auth`, {
        method: 'POST', headers, body: JSON.stringify({ tenantId: tenant.id, audience: 'coursecode-tests' })
    });
    return token;
}

export class Player {
    constructor(token) {
        this.headers = { authorization: `Bearer ${token}` };
    }

    importZip(zip) {
        return request(`${API}/course`, { method: 'POST', headers: { ...this.headers, 'content-type': 'application/zip' }, body: zip });
    }

    /**
     * The player looks registrations up with `WHERE id = :code OR code = :code`,
     * and MySQL reads the code "7b33..." as the id 7: another learner's
     * registration. Only a code that starts with a letter is safe.
     */
    async register(courseId, actor) {
        for (;;) {
            const registration = await this._post('/registration', { courseId, actor });
            if (/^[a-f]/.test(registration.code)) return registration;
        }
    }

    /** launchMode is left out to let the player choose. */
    launch(courseId, { actor, registration, launchMode }) {
        return this._post(`/course/${courseId}/launch-url/0`, {
            actor, reg: registration, returnUrl: `${PLAYER_ORIGIN}/__lms/returned`, ...(launchMode ? { launchMode } : {})
        });
    }

    registration(code) {
        return request(`${API}/registration/${code}`, { headers: this.headers });
    }

    session(id) {
        return request(`${API}/session/${id}`, { headers: this.headers });
    }

    _post(path, body) {
        return request(`${API}${path}`, { method: 'POST', headers: { ...this.headers, ...JSON_TYPE }, body: JSON.stringify(body) });
    }
}
