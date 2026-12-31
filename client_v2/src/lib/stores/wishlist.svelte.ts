import { getJson, HttpError } from '$lib/api/http';
import { live } from '$lib/api/live';
import { setSetting, type SettingResponse } from '$lib/api/settings';
import { parseWishes, withWish, type Wishes } from '$lib/bambu/wishlist';
import * as m from '$lib/paraglide/messages';
import { toasts } from './toasts.svelte';

// The wish list and the ordered filaments, kept on the server so that every device shows the same.
// A setting can only be written as a whole, so each change reads the current list first and touches
// nothing but its own variants: what another device added in the meantime stays.

/** Where the wish list was kept before, in each browser of its own. */
const OLD_KEY = 'spoolman.bambuWishlist';

const parse = (json: string | null | undefined) => {
	try {
		return parseWishes(JSON.parse(json ?? '{}'));
	} catch {
		return {};
	}
};
const read = async (key: string, signal?: AbortSignal) =>
	parse((await getJson<SettingResponse>(`/setting/${key}`, {}, signal)).value);

/** How long to wait before each further try. */
const RETRY_MS = [300, 1000, 2000];

/** Wait for the time and, on a phone that was put away, for the page to be looked at again. */
async function pause(ms: number) {
	await new Promise((resolve) => setTimeout(resolve, ms));
	while (document.hidden)
		await new Promise((resolve) => document.addEventListener('visibilitychange', resolve, { once: true }));
}

/**
 * Write the changes, trying again when the connection breaks. Phones drop connections often, also
 * after the server has already saved. Writing a count twice changes nothing.
 */
async function write(key: string, changes: Wishes) {
	for (let attempt = 0; ; attempt++) {
		try {
			return await setSetting(key, apply(await read(key), changes));
		} catch (e) {
			const refused = e instanceof HttpError && e.status < 500;
			if (refused || attempt >= RETRY_MS.length) throw e;
		}
		await pause(RETRY_MS[attempt]);
	}
}

class CountList {
	items = $state.raw<Wishes>({});

	/** Counts not sent yet. */
	#changes: Wishes = {};
	#saving = false;
	#missed = false;
	/** The save going on, which also takes along changes made meanwhile. */
	#saved = Promise.resolve(true);

	constructor(
		/** The setting it is kept in. */
		readonly key: string,
		private failedText: () => string,
		private oldKey?: string
	) {}

	/** Load the list and follow other devices' changes. Returns how to stop. */
	follow(onError: (e: unknown) => void): () => void {
		const ac = new AbortController();
		const refresh = () => this.#refresh(ac.signal).catch(onError);
		this.#refresh(ac.signal)
			.then(() => this.#takeOver())
			.catch(onError);
		const stop = live.subscribe(`setting/${this.key}`, {}, (event) => {
			// While saving, this may be older than what is shown.
			if (this.#saving) this.#missed = true;
			else this.items = parse((event.payload?.setting as SettingResponse | undefined)?.value);
		});
		// A sleeping phone misses events.
		const onVisible = () => {
			if (!document.hidden) refresh();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			ac.abort();
			stop();
			document.removeEventListener('visibilitychange', onVisible);
		};
	}

	set(key: string, count: number) {
		this.#change({ [key]: count });
	}

	clear() {
		this.#change(Object.fromEntries(Object.keys(this.items).map((key) => [key, 0])));
	}

	/** Change counts by these numbers, down to none. Returns whether that was saved. */
	async add(counts: Wishes, sign: 1 | -1 = 1): Promise<boolean> {
		// It may not be loaded yet, or a sleeping phone may have missed changes.
		await this.#refresh().catch(() => {});
		return this.#change(
			Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, (this.items[key] ?? 0) + sign * n]))
		);
	}

	async #refresh(signal?: AbortSignal) {
		const stored = await read(this.key, signal);
		if (!this.#saving) this.items = stored;
	}

	#change(changes: Wishes): Promise<boolean> {
		this.items = apply(this.items, changes);
		Object.assign(this.#changes, changes);
		if (!this.#saving) this.#saved = this.#save();
		return this.#saved;
	}

	async #save(): Promise<boolean> {
		this.#saving = true;
		this.#missed = false;
		let saved = true;
		try {
			while (Object.keys(this.#changes).length > 0) {
				const changes = this.#changes;
				this.#changes = {};
				await write(this.key, changes);
			}
		} catch (e) {
			console.error(`Failed to save ${this.key}`, e);
			toasts.error(this.failedText());
			this.#changes = {};
			this.#missed = true;
			saved = false;
		}
		this.#saving = false;
		if (this.#missed) await this.#refresh().catch(() => {});
		return saved;
	}

	/** Move this browser's old list over. What the server already has wins. */
	async #takeOver() {
		if (!this.oldKey) return;
		const old = parse(localStorage.getItem(this.oldKey));
		const missing = Object.entries(old).filter(([key]) => !this.items[key]);
		if (missing.length === 0 || (await this.#change(Object.fromEntries(missing))))
			localStorage.removeItem(this.oldKey);
	}
}

const apply = (wishes: Wishes, changes: Wishes) =>
	Object.entries(changes).reduce((all, [key, count]) => withWish(all, key, count), wishes);

export const wishlist = new CountList('bambu_wishlist', m['bambu.wishFailed'], OLD_KEY);
export const orders = new CountList('bambu_orders', m['bambu.orderFailed']);

/** Put these on order. What was on the wish list for it is done; if saving fails, it stays there. */
export async function order(counts: Wishes): Promise<boolean> {
	if (!(await orders.add(counts))) return false;
	await wishlist.add(counts, -1);
	return true;
}
