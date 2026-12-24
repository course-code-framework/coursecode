export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Polls until check() returns a truthy value, or throws with the last error. */
export async function waitFor(check, description, timeout = 20000) {
    const deadline = Date.now() + timeout;
    let lastError;
    do {
        try {
            const value = await check();
            if (value) return value;
        } catch (error) {
            lastError = error;
        }
        await sleep(200);
    } while (Date.now() < deadline);
    throw new Error(`Timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ''}`);
}
