/**
 * Route — the fastest route between two points (driving, or walking to a show nearby),
 * from Stadia's routing API.
 *
 * Stadia is the basemap's provider and routes over the same OpenStreetMap roads that are
 * drawn underneath, so the line lands on the streets you can see. The key is the same
 * public, domain-restricted one the tiles use.
 */

const ENDPOINT = 'https://api.stadiamaps.com/route/v1';

/** Decode a Valhalla polyline (precision 6) into [[lat, lng], ...]. */
export function decodePolyline6(str) {
    const out = [];
    let index = 0, lat = 0, lng = 0;
    const next = () => {
        let result = 0, shift = 0, byte;
        do {
            byte = str.charCodeAt(index++) - 63;
            result |= (byte & 0x1f) << shift;
            shift += 5;
        } while (byte >= 0x20);
        return result & 1 ? ~(result >> 1) : result >> 1;
    };
    while (index < str.length) {
        lat += next();
        lng += next();
        out.push([lat / 1e6, lng / 1e6]);
    }
    return out;
}

/**
 * @param {string} [costing]  'auto' between venues; 'pedestrian' from the user to a show nearby
 * @returns {Promise<{points: Array<[number, number]>, miles: number, minutes: number}|null>}
 *   null when no route could be had; callers should fall back rather than fail.
 */
/**
 * @param {number} [heading]  compass degrees the trip starts out on, so a start on a divided
 *   road (the Bay Bridge) snaps to the right carriageway
 */
export async function fetchRoute(apiKey, from, to, { timeoutMs = 6000, costing = 'auto', heading = null } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(`${ENDPOINT}?api_key=${apiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                locations: [
                    { lat: from.lat, lon: from.lng, ...(heading == null ? {} : { heading: Math.round(heading), heading_tolerance: 45 }) },
                    { lat: to.lat, lon: to.lng },
                ],
                costing,
                units: 'miles',
                directions_type: 'none',
            }),
            signal: ctrl.signal,
        });
        if (!res.ok) return null;
        const trip = (await res.json()).trip;
        const points = (trip?.legs || []).flatMap((leg) => decodePolyline6(leg.shape));
        if (points.length < 2) return null;
        return { points, miles: trip.summary.length, minutes: trip.summary.time / 60 };
    } catch (err) {
        console.warn('Route lookup failed:', err.message);
        return null;
    } finally {
        clearTimeout(timer);
    }
}
