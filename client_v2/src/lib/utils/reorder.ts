import type { Filament } from '$lib/types';
import { REORDER_FIELD } from './ownFields';

// The stock at which a filament should be bought again.

/** For filaments without a limit of their own, in grams. */
export const DEFAULT_REORDER_BELOW = 1000;

/** The filament's own limit in grams; undefined if it has none. */
export function ownReorderBelow(filament: Filament): number | undefined {
	const raw = filament.extra[REORDER_FIELD];
	const grams = raw && raw !== 'null' ? Number(raw) : NaN;
	return Number.isFinite(grams) && grams >= 0 ? grams : undefined;
}

/**
 * Whether a stock shared by these filaments is below their limit. Without a filament there is
 * nothing to buy again; 0 turns the reminder off.
 */
export function needsReorder(grams: number, filaments: Filament[]): boolean {
	return filaments.some((f) => grams < (ownReorderBelow(f) ?? DEFAULT_REORDER_BELOW));
}
