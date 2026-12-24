/** Reads what was stored: statements from the LRS, requests from the recorders. */
import { EDGE_URL, GATE_URL, LRS_AUTH, LRS_URL, request } from './env.mjs';

const HEADERS = { authorization: LRS_AUTH, 'x-experience-api-version': '1.0.3' };

/** Every statement of a registration, in the order the LRS stored them. */
export async function readStatements(registration) {
    const statements = [];
    let next = `${LRS_URL}/statements?registration=${registration}&ascending=true&limit=50`;
    while (next) {
        const page = await request(next, { headers: HEADERS });
        statements.push(...page.statements);
        next = page.more ? new URL(page.more, LRS_URL).href : null;
    }
    return statements;
}

/** What the course sent to the player, with the player's answers. */
export const readCourseRequests = registration => request(`${EDGE_URL}/__recorder/requests?registration=${registration}`);

/**
 * Makes the LRS fail for one registration. See services/recorder.mjs for the
 * modes. "hang" is in front of the player: while the player itself waits for
 * the LRS, it locks tables and keeps the learners of other tests waiting too.
 */
export const startOutage = (registration, outage) => request(
    `${outage.mode === 'hang' ? EDGE_URL : GATE_URL}/__recorder/outage/${registration}`,
    { method: 'PUT', body: JSON.stringify(outage) }
);
export const endOutage = registration => Promise.all([EDGE_URL, GATE_URL].map(url =>
    request(`${url}/__recorder/outage/${registration}`, { method: 'DELETE' })));
