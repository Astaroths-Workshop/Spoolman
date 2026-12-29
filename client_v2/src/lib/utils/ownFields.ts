import { FieldType, type FieldParams } from '$lib/api/fields';
import { fields } from '$lib/stores/fields.svelte';
import * as m from '$lib/paraglide/messages';

// What this fork keeps on a filament beyond the original Spoolman. It lives in ordinary extra
// fields, so that the database stays the original's and other programs can read it.

/** The stock in grams at which to buy again; see reorder.ts. */
export const REORDER_FIELD = 'reorder_below';
/** The location each barcode belongs to; see barcode.ts. */
export const BARCODE_LOCATIONS_FIELD = 'barcode_locations';

const DEFINITIONS: Record<string, () => Omit<FieldParams, 'order'>> = {
	[REORDER_FIELD]: () => ({ name: m['reorder.below'](), unit: 'g', field_type: FieldType.integer }),
	[BARCODE_LOCATIONS_FIELD]: () => ({ name: m['barcode.locations'](), field_type: FieldType.text })
};

/**
 * Define those of the fields that are about to be written and don't exist yet; the server refuses
 * unknown ones. Not done up front, so that whoever doesn't use them never sees them.
 */
export async function defineOwnFields(extra: Record<string, unknown>): Promise<void> {
	for (const key of Object.keys(extra)) {
		const definition = DEFINITIONS[key];
		const defined = () => fields.get('filament').some((f) => f.key === key);
		if (!definition || defined()) continue;
		await fields.load('filament');
		if (defined()) continue;
		const order = Math.max(-1, ...fields.get('filament').map((f) => f.order)) + 1;
		await fields.save('filament', key, { ...definition(), order });
	}
}
