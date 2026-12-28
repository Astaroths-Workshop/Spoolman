import { describe, expect, it } from 'vitest';
import { mapFilament } from '$lib/api/map';
import { needsReorder, ownReorderBelow } from './reorder';

const filament = (limit?: string) =>
	mapFilament({ id: 1, name: 'Black', extra: limit === undefined ? {} : { reorder_below: limit } });

describe('reorder limit', () => {
	it('reads the limit and ignores what is no weight', () => {
		expect(ownReorderBelow(filament('2500'))).toBe(2500);
		expect(ownReorderBelow(filament('0'))).toBe(0);
		expect(ownReorderBelow(filament())).toBeUndefined();
		expect(ownReorderBelow(filament('null'))).toBeUndefined();
		expect(ownReorderBelow(filament('"x"'))).toBeUndefined();
	});
	it('defaults to a full spool, which is still enough', () => {
		expect(needsReorder(1000, [filament()])).toBe(false);
		expect(needsReorder(999, [filament()])).toBe(true);
	});
	it('uses the limit of its own, 0 being never', () => {
		expect(needsReorder(2000, [filament('3000')])).toBe(true);
		expect(needsReorder(0, [filament('0')])).toBe(false);
	});
	it('has nothing to reorder without a filament', () => {
		expect(needsReorder(0, [])).toBe(false);
	});
});
