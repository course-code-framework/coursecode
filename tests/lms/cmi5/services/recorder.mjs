/**
 * Recording reverse proxy, used in front of the player ("edge") and in front
 * of the LRS ("gate"). No dependencies: it runs in a bare Node container.
 *
 *   GET  /__recorder/requests?registration=<id>   Requests seen, oldest first
 *   PUT  /__recorder/outage/<registration>        { mode, verbs, status }
 *   DEL  /__recorder/outage/<registration>        Ends the outage
 *   GET  /__lms/                                  A page to launch from and return to
 *
 * An outage only affects moveOn statements (or all, with every: true) of one
 * registration, so tests can run side by side. Modes:
 *   refuse       answer with the status, the LRS never sees the statement
 *   hang         never answer
 *   lose-answer  the LRS stores the statement, the sender gets the status
 */
import http from 'node:http';

const TARGET = new URL(process.env.TARGET);
const MOVE_ON = 'https://w3id.org/xapi/cmi5/context/categories/moveon';
const requests = [];
const outages = new Map();

function parseStatements(req, body) {
    if (!['POST', 'PUT'].includes(req.method) || !/\/statements(\?|$)/.test(req.url)) return [];
    try {
        return [JSON.parse(body.toString('utf8'))].flat();
    } catch {
        return [];
    }
}

function findOutage(statements) {
    for (const statement of statements) {
        const outage = outages.get(statement.context?.registration);
        if (!outage) continue;
        const isMoveOn = (statement.context.contextActivities?.category || []).some(({ id }) => id === MOVE_ON);
        const verb = statement.verb?.id?.split('/').pop();
        if ((isMoveOn || outage.every) && (!outage.verbs || outage.verbs.includes(verb))) return outage;
    }
    return null;
}

function json(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value ?? null));
}

function control(req, res, body) {
    const url = new URL(req.url, 'http://recorder');
    const [, , resource, registration] = url.pathname.split('/');
    if (resource === 'requests') {
        const wanted = url.searchParams.get('registration');
        return json(res, 200, requests.filter(entry => !wanted || entry.registration === wanted));
    }
    if (resource === 'outage' && req.method === 'PUT') outages.set(registration, JSON.parse(body.toString()));
    if (resource === 'outage' && req.method === 'DELETE') outages.delete(registration);
    return json(res, 200, { ok: true });
}

function forward(req, body, onAnswer, onError) {
    const headers = { ...req.headers, host: req.headers.host };
    delete headers['transfer-encoding'];
    delete headers.connection;
    if (body.length) headers['content-length'] = String(body.length);
    const upstream = http.request({
        host: TARGET.hostname, port: TARGET.port, method: req.method, path: req.url, headers
    }, answer => {
        const chunks = [];
        answer.on('data', chunk => chunks.push(chunk));
        answer.on('end', () => onAnswer(answer, Buffer.concat(chunks)));
        answer.on('error', onError);
    });
    upstream.on('error', onError);
    upstream.end(body);
}

http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => { /* The client went away */ });
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
        const body = Buffer.concat(chunks);
        if (req.url.startsWith('/__recorder/')) return control(req, res, body);
        if (req.url.startsWith('/__lms/')) {
            res.writeHead(200, { 'content-type': 'text/html' });
            return res.end('<!doctype html><title>Test LMS</title><h1>Test LMS</h1>');
        }

        const statements = parseStatements(req, body);
        const url = new URL(req.url, 'http://recorder');
        const entry = {
            at: new Date().toISOString(),
            method: req.method,
            path: url.pathname,
            stateId: url.searchParams.get('stateId') || undefined,
            registration: statements[0]?.context?.registration || url.searchParams.get('registration') || undefined,
            verbs: statements.length ? statements.map(statement => statement.verb?.id?.split('/').pop()) : undefined,
            statements: statements.length ? statements : undefined,
            status: null
        };
        const isXapi = /\/(lrs|xapi)\//.test(url.pathname);
        if (isXapi) requests.push(entry);

        const answerWith = (status, headers, payload) => {
            entry.status = status;
            entry.answeredAt = new Date().toISOString();
            if (status >= 400) entry.answer = payload.toString('utf8').slice(0, 2000);
            if (isXapi) console.log(entry.at, status, req.method, entry.path, entry.stateId || '', (entry.verbs || []).join(','), entry.answer || '');
            res.writeHead(status, headers).end(payload);
        };
        const fail = error => answerWith(502, { 'content-type': 'text/plain' }, Buffer.from(`recorder: ${error.message}`));
        const outage = findOutage(statements);
        if (outage) {
            entry.outage = outage.mode;
            if (outage.mode === 'hang') return undefined;
            if (outage.mode === 'refuse') return answerWith(outage.status || 503, {}, Buffer.from('LRS outage (test)'));
        }
        return forward(req, body, (answer, payload) => {
            if (outage?.mode === 'lose-answer') return answerWith(outage.status || 502, {}, Buffer.from('Answer lost (test)'));
            const headers = { ...answer.headers };
            delete headers['transfer-encoding'];
            delete headers.connection;
            if (![204, 304].includes(answer.statusCode)) headers['content-length'] = String(payload.length);
            return answerWith(answer.statusCode, headers, payload);
        }, fail);
    });
}).listen(8000, () => console.log(`Recording ${TARGET.href}`));
process.on('SIGTERM', () => process.exit(0));
