import type { Filament } from '$lib/types';
import { BARCODE_LOCATIONS_FIELD } from './ownFields';

// The barcode on a filament's box (EAN/UPC, or Amazon's own label), kept in the filament's article number. A color
// sold in several packagings has one barcode for each, so the field may hold several, separated by
// spaces, next to whatever else the user keeps there.

/** Longest article number the API accepts. */
const MAX_ARTICLE_NUMBER = 64;

/** Amazon's label for one article (FNSKU), which it sticks on the box over or instead of the EAN. */
const AMAZON_LABEL = /^X00[0-9A-Z]{7}$/;

/**
 * An Amazon label as it is, a retail code as a 13 or 14 digit GTIN, or null if it isn't a valid one. The same code reads as
 * 12 digits (UPC-A) or 13 (EAN-13 with a leading zero) depending on the scanner, hence the padding.
 */
export function normalizeBarcode(raw: string): string | null {
	const digits = raw.trim();
	if (AMAZON_LABEL.test(digits)) return digits;
	if (!/^(\d{8}|\d{12,14})$/.test(digits)) return null;
	const sum = [...digits]
		.reverse()
		.slice(1)
		.reduce((total, d, i) => total + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
	if ((10 - (sum % 10)) % 10 !== Number(digits.at(-1))) return null;
	return digits.length === 8 ? digits : digits.replace(/^0(?=\d{13}$)/, '').padStart(13, '0');
}

const parts = (articleNumber: string | undefined) => (articleNumber ?? '').split(/[\s,;]+/).filter(Boolean);

export function hasBarcode(articleNumber: string | undefined, code: string): boolean {
	return parts(articleNumber).some((p) => normalizeBarcode(p) === code);
}

/** The article number with the barcode added, or null if there is no room for it. */
export function withBarcode(articleNumber: string | undefined, code: string): string | null {
	if (hasBarcode(articleNumber, code)) return articleNumber!;
	const next = [articleNumber?.trim(), code].filter(Boolean).join(' ');
	return next.length <= MAX_ARTICLE_NUMBER ? next : null;
}

export function withoutBarcode(articleNumber: string | undefined, code: string): string {
	return parts(articleNumber)
		.filter((p) => normalizeBarcode(p) !== code)
		.join(' ');
}

export function filamentWithBarcode(filaments: Filament[], code: string): Filament | undefined {
	return filaments.find((f) => hasBarcode(f.articleNumber, code));
}

// Refills and spools of one color differ only in their barcode, so the location a barcode belongs to
// is what files them in the right place. Kept on the filament, and thus the same on every device.

/** The barcodes in an article number, without whatever else is in there. */
export function barcodesOf(articleNumber: string | undefined): string[] {
	const codes = parts(articleNumber).map(normalizeBarcode);
	return [...new Set(codes.filter((c) => c !== null))];
}

function linkedLocations(filament: Filament): Record<string, string> {
	try {
		// A text field, whose value is JSON in itself.
		const stored: unknown = JSON.parse(JSON.parse(filament.extra[BARCODE_LOCATIONS_FIELD] ?? '"{}"'));
		return stored && typeof stored === 'object' ? (stored as Record<string, string>) : {};
	} catch {
		return {};
	}
}

/** The location this barcode belongs to, or '' if none was set. */
export function linkedLocation(filament: Filament | undefined, code: string): string {
	return (filament && linkedLocations(filament)[code]) || '';
}

/**
 * The extra field's value once the barcode belongs to that location, '' being none. Undefined if
 * that leaves nothing to keep. Barcodes the filament no longer has are dropped.
 */
export function withLinkedLocation(filament: Filament, code: string, location: string): string | undefined {
	const known = [...barcodesOf(filament.articleNumber), code];
	const links = Object.entries({ ...linkedLocations(filament), [code]: location.trim() });
	const kept = links.filter(([c, l]) => l && known.includes(c));
	return kept.length ? JSON.stringify(JSON.stringify(Object.fromEntries(kept))) : undefined;
}
