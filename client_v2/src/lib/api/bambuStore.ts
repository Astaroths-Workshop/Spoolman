import { getJson, postJson } from './http';
import type { MultiColorDirection } from '$lib/types';

// The Bambu Lab store's filament range, as the server last read it (spoolman/bambustore.py).

export interface StoreVariant {
	packaging: 'refill' | 'spool';
	/** Net weight in grams. */
	weight?: number;
	price?: number;
	currency?: string;
	available: boolean;
	url: string;
}

export interface StoreColor {
	code: string;
	name: string;
	/** Product line, if one product covers several, e.g. "TPU 90A". */
	line?: string;
	material?: string;
	external_name?: string;
	/** Ids of this color in the external filament database, one per net weight. */
	external_ids: string[];
	color_hexes: string[];
	multi_color_direction?: MultiColorDirection;
	variants: StoreVariant[];
}

export interface StoreProduct {
	slug: string;
	name: string;
	/** Unknown until the server has read the page again after an update. */
	product_id?: string;
	url: string;
	fetched: string;
	colors: StoreColor[];
}

export interface StoreCatalog {
	enabled: boolean;
	pending: number;
	paused_until?: string;
	products: StoreProduct[];
}

export function getStoreCatalog(signal?: AbortSignal): Promise<StoreCatalog> {
	return getJson<StoreCatalog>('/bambu-store', {}, signal);
}

/** Have the server read one product page now. Answers with the whole, updated range. */
export function refreshStoreProduct(slug: string): Promise<StoreCatalog> {
	return postJson<StoreCatalog>(`/bambu-store/${encodeURIComponent(slug)}/refresh`, {});
}
