import type { Spool } from '$lib/types';

// Moving spools with the scanner: what the code on a shelf looks like, and which spools a box
// may stand for.

const LOCATION_RE = /^web\+spoolman:l-(.+)$/i;

/** The code on a shelf. Locations have no id, so it carries the name. */
export function locationCode(name: string): string {
	return `WEB+SPOOLMAN:L-${encodeURIComponent(name)}`;
}

/** The location a scanned code stands for, or null if it is no shelf's code. */
export function parseLocationCode(raw: string): string | null {
	const name = LOCATION_RE.exec(raw.trim())?.[1];
	if (!name) return null;
	try {
		return decodeURIComponent(name).trim() || null;
	} catch {
		return null;
	}
}

/** Spools of one filament that lie in the same place, so any of them will do. */
export interface MoveSource {
	location: string;
	spools: Spool[];
}

/**
 * The places a box may have been taken from; no location comes last. Within one, unopened spools
 * come first, then the oldest: a box that still has its barcode is most likely an unopened one.
 */
export function moveSources(spools: Spool[]): MoveSource[] {
	const byLocation = new Map<string, Spool[]>();
	for (const s of spools) {
		if (s.archived) continue;
		byLocation.set(s.location, [...(byLocation.get(s.location) ?? []), s]);
	}
	return [...byLocation]
		.map(([location, list]) => ({
			location,
			spools: list.sort((a, b) => Number(b.unused) - Number(a.unused) || a.id - b.id)
		}))
		.sort((a, b) => Number(!a.location) - Number(!b.location) || a.location.localeCompare(b.location));
}
