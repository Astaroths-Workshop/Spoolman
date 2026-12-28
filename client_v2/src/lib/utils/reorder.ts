import { FieldType } from '$lib/api/fields';
import { fields } from '$lib/stores/fields.svelte';
import type { Filament } from '$lib/types';
import * as m from '$lib/paraglide/messages';

// The stock at which a filament should be bought again. It is kept in an ordinary extra field, so
// that the database stays the one of the original Spoolman and other programs can read it.

export const REORDER_FIELD = 'reorder_below';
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

/** Define the extra field the first time a limit is set; the server refuses unknown fields. */
export async function ensureReorderField(): Promise<void> {
	await fields.load('filament');
	const defs = fields.get('filament');
	if (!fields.isLoaded('filament') || defs.some((f) => f.key === REORDER_FIELD)) return;
	await fields.save('filament', REORDER_FIELD, {
		name: m['reorder.below'](),
		order: Math.max(-1, ...defs.map((f) => f.order)) + 1,
		unit: 'g',
		field_type: FieldType.integer
	});
}
