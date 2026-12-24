import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('external reporter delivery', () => {
    const originals = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
    let listeners;
    let eventBus;
    let sendBeacon;

    beforeEach(async () => {
        vi.resetModules();
        vi.useFakeTimers();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(console, 'log').mockImplementation(() => {});
        listeners = {};
        sendBeacon = vi.fn(() => true);
        vi.stubGlobal('navigator', { userAgent: 'test', sendBeacon });
        globalThis.window = {
            location: { href: 'https://course.example/index.html' },
            addEventListener: (type, cb) => { listeners[type] = cb; }
        };
        globalThis.document = { querySelector: () => null };
        globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true }));
        ({ eventBus } = await import('../../../framework/js/core/event-bus.js'));
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        Object.assign(globalThis, originals);
    });

    async function startDataReporter(endpoint) {
        const { initDataReporter, reportData } = await import('../../../framework/js/utilities/data-reporter.js');
        initDataReporter({ environment: { dataReporting: { endpoint } } });
        reportData('survey', { answer: 1 });
    }

    it('uses keepalive fetch, not a beacon the browser blocks, for a cross-origin endpoint', async () => {
        await startDataReporter('https://worker.example/data');
        listeners.pagehide();
        expect(sendBeacon).not.toHaveBeenCalled();
        expect(fetch).toHaveBeenCalledWith('https://worker.example/data', expect.objectContaining({ keepalive: true }));
    });

    it('keeps using a beacon for a same-origin endpoint', async () => {
        await startDataReporter('/data');
        listeners.pagehide();
        expect(sendBeacon).toHaveBeenCalledOnce();
    });

    it('sends the exit batch with keepalive so closing the page cannot cancel it', async () => {
        await startDataReporter('https://worker.example/data');
        await eventBus.emitAsync('session:beforeTerminate');
        expect(fetch).toHaveBeenCalledWith('https://worker.example/data', expect.objectContaining({ keepalive: true }));
    });

    it('splits a backlog larger than one request may carry', async () => {
        fetch.mockResolvedValueOnce({ ok: false, status: 503 });
        const { initDataReporter, reportData } = await import('../../../framework/js/utilities/data-reporter.js');
        initDataReporter({ environment: { dataReporting: { endpoint: 'https://worker.example/data', batchSize: 250 } } });
        for (let i = 0; i < 250; i++) reportData('survey', { i });
        await vi.advanceTimersByTimeAsync(5000);

        const sent = fetch.mock.calls.map(([, init]) => JSON.parse(init.body).records.map(r => r.data.i));
        expect(sent.every(records => records.length <= 100)).toBe(true);
        expect(sent.slice(1).flat()).toEqual(Array.from({ length: 250 }, (_, i) => i));
    });

    it('sends the whole backlog in several requests when the page closes', async () => {
        const { initDataReporter, reportData } = await import('../../../framework/js/utilities/data-reporter.js');
        initDataReporter({ environment: { dataReporting: { endpoint: 'https://worker.example/data', batchSize: 1000 } } });
        for (let i = 0; i < 150; i++) reportData('survey', { i });
        listeners.pagehide();
        expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body).records.length)).toEqual([100, 50]);
    });

    it('reports a course error raised while an earlier report is still being sent', async () => {
        const { initErrorReporter } = await import('../../../framework/js/utilities/error-reporter.js');
        const { logger } = await import('../../../framework/js/utilities/logger.js');
        let finishFirst;
        fetch.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }));
        initErrorReporter({ environment: { errorReporting: { endpoint: 'https://worker.example/errors' } } });

        logger.error('first failure');
        await vi.advanceTimersByTimeAsync(2000);
        logger.error('second failure');
        finishFirst({ ok: true });
        await vi.advanceTimersByTimeAsync(2000);

        expect(fetch).toHaveBeenCalledTimes(2);
        expect(JSON.parse(fetch.mock.calls[1][1].body).message).toBe('second failure');
    });

    describe('when the page closes before the batch is sent', () => {
        let logger;
        const messages = () => fetch.mock.calls.map(([, init]) => JSON.parse(init.body).message);

        beforeEach(async () => {
            const { initErrorReporter } = await import('../../../framework/js/utilities/error-reporter.js');
            ({ logger } = await import('../../../framework/js/utilities/logger.js'));
            initErrorReporter({ environment: { errorReporting: { endpoint: 'https://worker.example/errors' } } });
        });

        it('sends queued errors once, with keepalive', async () => {
            logger.error('last failure');
            listeners.pagehide();
            expect(messages()).toEqual(['last failure']);
            expect(fetch.mock.calls[0][1].keepalive).toBe(true);
            await vi.advanceTimersByTimeAsync(5000);
            expect(fetch).toHaveBeenCalledTimes(1);
        });

        it('sends queued errors when the page is hidden, but not when it is shown', () => {
            logger.error('last failure');
            document.visibilityState = 'visible';
            listeners.visibilitychange();
            expect(fetch).not.toHaveBeenCalled();
            document.visibilityState = 'hidden';
            listeners.visibilitychange();
            expect(messages()).toEqual(['last failure']);
        });

        it('sends errors raised by the unload handlers themselves', () => {
            listeners.pagehide();
            logger.error('emergency save failed');
            expect(messages()).toEqual(['emergency save failed']);
        });

        it('batches again after the page is restored', async () => {
            listeners.pagehide();
            listeners.pageshow();
            logger.error('later failure');
            expect(fetch).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(2000);
            expect(messages()).toEqual(['later failure']);
        });
    });

    it('does not report its own delivery failure', async () => {
        const { initErrorReporter } = await import('../../../framework/js/utilities/error-reporter.js');
        const { logger } = await import('../../../framework/js/utilities/logger.js');
        fetch.mockResolvedValue({ ok: false, status: 500 });
        initErrorReporter({ environment: { errorReporting: { endpoint: 'https://worker.example/errors' } } });
        logger.error('first failure');
        await vi.advanceTimersByTimeAsync(10000);
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});

describe('example channel relay', () => {
    it('delivers to other listeners when one client has stopped reading', async () => {
        const { ChannelRelay } = await import('../../../framework/docs/examples/cloudflare-channel-relay.js');
        vi.useFakeTimers({ toFake: ['setInterval'] });
        try {
            const relay = new ChannelRelay();
            const get = () => relay.fetch(new Request('https://relay.example/room'));
            await get(); // connected, never reads
            const reader = (await get()).body.getReader();
            const read = reader.read();

            const publish = relay.fetch(new Request('https://relay.example/room', { method: 'POST', body: '{"n":1}' }));
            const result = await Promise.race([publish, new Promise(resolve => setTimeout(() => resolve('blocked'), 500))]);

            expect(result).not.toBe('blocked');
            expect(new TextDecoder().decode((await read).value)).toBe('data: {"n":1}\n\n');
        } finally {
            vi.useRealTimers();
        }
    });
});
