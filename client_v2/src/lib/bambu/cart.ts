import type { WishRow } from './wishlist';

// Filling the store's cart from the wish list. The store has no link that does this and other sites
// can't reach its cart, so the list travels in the link and a bookmark, run on the store's own
// page, passes it to the function behind the store's "Add to cart" button.

export interface CartTexts {
	empty: string;
	changed: string;
	failed: string;
}

const skuOf = (row: WishRow) => new URL(row.variant.url).searchParams.get('id');

/** The rows the store can take: in stock, and with both of its numbers known. */
export const cartRows = (rows: WishRow[]) =>
	rows.filter((r) => r.variant.available && r.productId && skuOf(r));

const entry = (r: WishRow) =>
	`${skuOf(r)}.${r.productId}.${r.count}.${encodeURIComponent(`${r.material} ${r.color.name}`)}`;

/** The first row's store page, carrying all rows as "sku.product.count.name". */
export const cartLink = (rows: WishRow[]) => `${rows[0].variant.url}#spoolman=${rows.map(entry).join(',')}`;

/**
 * Runs on the store's page, as the text of a bookmark: it must not use anything from outside itself.
 * Items go in one at a time, so one the store refuses doesn't hold up the others.
 */
export async function fillCart(texts: CartTexts) {
	const path = '/mall-order/v1/cart/add"';
	const list = /^#spoolman=(\d+\.\d+\.\d{1,2}\..+)$/.exec(location.hash);
	if (!list) return alert(texts.empty);

	type Add = (
		items: object[],
		gifts: object[],
		pageType: number
	) => Promise<{ status?: number; needRedirect?: boolean }>;
	type Require = ((id: string) => Record<string, Add>) & { m: Record<string, unknown> };
	let load: Require | undefined;
	const chunks = (window as unknown as { webpackChunk_N_E?: unknown[] }).webpackChunk_N_E;
	chunks?.push([[Symbol()], {}, (r: Require) => (load = r)]);
	const id = load && Object.keys(load.m).find((k) => String(load!.m[k]).includes(path));
	const add = id && Object.values(load!(id)).find((f) => String(f).includes(path));
	if (!add) return alert(texts.changed);

	// Taken off the address first: a second click must not add everything twice.
	history.replaceState(history.state, '', location.pathname + location.search);
	const failed: string[] = [];
	for (const item of list[1].split(',')) {
		const [productSkuId, productId, count, ...name] = item.split('.');
		const label = `${count} × ${decodeURIComponent(name.join('.'))}`;
		try {
			const answer = await add([{ quantity: Number(count), productSkuId, productId, subItems: [] }], [], 0);
			// 1 and 2: the product or this variant is no longer sold. A redirect asks to log in again.
			if (answer?.needRedirect || [1, 2].includes(Number(answer?.status))) failed.push(label);
		} catch (e) {
			failed.push(`${label}: ${(e as Error)?.message ?? e}`);
		}
	}
	if (failed.length) alert([texts.failed, ...failed].join('\n'));
	location.assign('/cart');
}

/** The bookmark's address. */
export const cartBookmark = (texts: CartTexts) =>
	`javascript:${encodeURIComponent(`(${fillCart})(${JSON.stringify(texts)})`)}`;
