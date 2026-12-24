/** Reads LMS records in one shape for every LMS and SCORM version. */

/** Seconds in a SCORM 1.2 time (HHHH:MM:SS.SS) or an ISO 8601 duration. */
export function toSeconds(time) {
    if (!time) return 0;
    const iso = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(time);
    if (iso) {
        const [days, hours, minutes, seconds] = iso.slice(1).map(part => Number(part || 0));
        return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
    }
    const [hours, minutes, seconds] = time.split(':').map(Number);
    return (hours * 60 + minutes) * 60 + seconds;
}
