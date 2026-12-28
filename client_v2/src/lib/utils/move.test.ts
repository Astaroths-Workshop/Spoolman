import { describe, expect, it } from 'vitest';
import { mapSpool } from '$lib/api/map';
import { locationCode, moveSources, parseLocationCode } from './move';
import { parseSpoolCode } from './spoolCode';

describe('shelf codes', () => {
	it('carry any location name', () => {
		for (const name of ['Lager mit Spule', 'Regal 3/B', 'Küche & Büro 100%'])
			expect(parseLocationCode(locationCode(name))).toBe(name);
	});
	it('are not mixed up with other codes', () => {
		expect(parseSpoolCode(locationCode('1'))).toBeNull();
		for (const raw of ['WEB+SPOOLMAN:S-1', 'WEB+SPOOLMAN:L-', 'WEB+SPOOLMAN:L-%E0', '4006381333931'])
			expect(parseLocationCode(raw)).toBeNull();
	});
});

describe('moveSources', () => {
	const spool = (id: number, location: string, used = 0, archived = false) =>
		mapSpool({ id, location, used_weight: used, archived });

	it('groups by location, unopened and oldest spools first', () => {
		const sources = moveSources([
			spool(5, ''),
			spool(4, 'Shelf'),
			spool(1, 'Shelf', 300),
			spool(3, 'Shelf'),
			spool(2, 'AMS', 100),
			spool(6, 'Attic', 0, true)
		]);
		expect(sources.map((s) => [s.location, s.spools.map((x) => x.id)])).toEqual([
			['AMS', [2]],
			['Shelf', [3, 4, 1]],
			['', [5]]
		]);
	});
});
