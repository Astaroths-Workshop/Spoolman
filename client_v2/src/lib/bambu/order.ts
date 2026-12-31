import type { Range } from './range';
import { withWish, type Wishes } from './wishlist';

// Reading what was bought from text copied off the store's cart or order page. Each item there has a
// line like "Gold (13405) / Refill / 1 kg", in the store's language, followed by one like "x 2".

export interface ParsedOrder {
	counts: Wishes;
	spools: number;
	/** Lines naming a color or packaging the range doesn't have. */
	unknown: string[];
}

const ITEM = /^.*\((\d{5})\)(.*)$/gm;
const COUNT = /^\s*[x×]\s*(\d{1,2})\s*$/im;
const WEIGHT = /(\d+(?:[.,]\d+)?)\s*(kg|g)\b/i;

function weightOf(text: string) {
	const match = WEIGHT.exec(text);
	return match && Number(match[1].replace(',', '.')) * (match[2].toLowerCase() === 'kg' ? 1000 : 1);
}

export function parseOrder(text: string, range: Range): ParsedOrder {
	// Some systems copy "ü" as two characters.
	const plain = text.normalize('NFC');
	const colors = new Map(range.products.flatMap((p) => p.colors.map((c) => [c.color.code, c.color])));
	const items = [...plain.matchAll(ITEM)];
	const order: ParsedOrder = { counts: {}, spools: 0, unknown: [] };
	items.forEach((item, i) => {
		const [line, code, rest] = item;
		const packaging = /refill|nachfüll/i.test(rest) ? 'refill' : 'spool';
		const offers = colors.get(code)?.variants.filter((v) => v.packaging === packaging) ?? [];
		const offer = offers.find((v) => v.weight === weightOf(rest)) ?? offers[0];
		if (!offer) {
			order.unknown.push(line.trim());
			return;
		}
		// The count belongs to this item only if it comes before the next one.
		const after = plain.slice(item.index + line.length, items[i + 1]?.index);
		const count = Number(COUNT.exec(after)?.[1] ?? 1);
		order.counts = withWish(order.counts, offer.url, (order.counts[offer.url] ?? 0) + count);
		order.spools += count;
	});
	return order;
}
