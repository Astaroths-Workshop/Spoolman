<script lang="ts">
	/* eslint-disable svelte/no-navigation-without-resolve --
	   Internal hrefs come from libraryHref(), which already applies the deploy base path;
	   the others point at the store. */
	import Button from '$components/Button.svelte';
	import Swatch from '$components/Swatch.svelte';
	import Toggle from '$components/Toggle.svelte';
	import {
		getStoreCatalog,
		refreshStoreProduct,
		type StoreCatalog,
		type StoreVariant
	} from '$lib/api/bambuStore';
	import { getList, isAbortError } from '$lib/api/http';
	import { live } from '$lib/api/live';
	import { mapFilament, mapSpool, mapVendor } from '$lib/api/map';
	import { buildRange, filterRange, type RangeProduct, type Stock } from '$lib/bambu/range';
	import { cartBookmark, cartLink, cartRows } from '$lib/bambu/cart';
	import { parseOrder } from '$lib/bambu/order';
	import { MAX_WISH, parseCount, wishRows, type Wishes } from '$lib/bambu/wishlist';
	import { libraryHref } from '$lib/library/params';
	import { collapsedGroups, groupId } from '$lib/stores/collapsedGroups.svelte';
	import { toasts } from '$lib/stores/toasts.svelte';
	import { order, orders, wishlist } from '$lib/stores/wishlist.svelte';
	import type { Filament, Spool, Vendor } from '$lib/types';
	import { weightAuto } from '$lib/utils/format';
	import { getLocale } from '$lib/paraglide/runtime';
	import * as m from '$lib/paraglide/messages';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import { tick, type Snippet } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';

	let catalog = $state.raw<StoreCatalog>();
	let filaments = $state.raw<Filament[]>([]);
	let spools = $state.raw<Spool[]>([]);
	let vendors = $state.raw<Vendor[]>([]);
	let failed = $state(false);

	let search = $state('');
	let onlyOwned = $state(false);
	let onlyAvailable = $state(false);
	let onlyLow = $state(false);
	let onlyOrdered = $state(false);

	let wishes = $derived(wishlist.items);
	// The field being typed in may be empty for a moment; it only counts once it is left.
	let emptyField = $state('');
	let listShown = $state(false);
	let list = $state<HTMLElement>();
	let copied = $state(false);
	const bookmark = cartBookmark({
		empty: m['bambu.cartEmpty'](),
		changed: m['bambu.cartChanged'](),
		failed: m['bambu.cartFailed']()
	});

	async function copyBookmark() {
		await navigator.clipboard.writeText(bookmark);
		copied = true;
	}

	function typeCount(list: typeof wishlist, key: string, field: string, input: HTMLInputElement) {
		const count = parseCount(input.value);
		emptyField = count ? '' : field;
		if (count) list.set(key, count);
		input.value = count ? String(count) : '';
	}

	function leaveCount(list: typeof wishlist, key: string, field: string) {
		if (emptyField === field) list.set(key, 0);
		emptyField = '';
	}

	let orderText = $state('');
	let ordering = $state(false);

	/** Returns whether it was saved. Not twice at once: that would count everything double. */
	async function putOnOrder(counts: Wishes): Promise<boolean> {
		ordering = true;
		try {
			return await order(counts);
		} finally {
			ordering = false;
		}
	}

	async function takeOrderText() {
		if (await putOnOrder(parsed.counts)) orderText = '';
	}

	async function showList() {
		listShown = true;
		await tick();
		list?.scrollIntoView({ block: 'center' });
	}

	function resetWishes() {
		wishlist.clear();
		listShown = false;
	}

	const refreshing = new SvelteSet<string>();

	async function refresh(slug: string, name: string) {
		refreshing.add(slug);
		try {
			catalog = await refreshStoreProduct(slug);
		} catch (e) {
			console.error('Failed to refresh a store product', e);
			toasts.error(m['bambu.refreshFailed']({ name }));
		} finally {
			refreshing.delete(slug);
		}
	}

	async function loadStock(signal: AbortSignal) {
		const [f, s, v] = await Promise.all([
			getList('/filament', {}, signal),
			getList('/spool', {}, signal),
			getList('/vendor', {}, signal)
		]);
		filaments = f.items.map((x) => mapFilament(x as object));
		spools = s.items.map((x) => mapSpool(x as object));
		vendors = v.items.map((x) => mapVendor(x as object));
	}

	$effect(() => {
		const ac = new AbortController();
		const onError = (e: unknown) => {
			if (isAbortError(e, ac.signal)) return;
			console.error('Failed to load the Bambu range', e);
			failed = true;
		};
		Promise.all([getStoreCatalog(ac.signal), loadStock(ac.signal)])
			.then(([c]) => (catalog = c))
			.catch(onError);
		const unfollow = [wishlist, orders].map((list) => list.follow(onError));

		// Adding several spools sends one event each, so wait for the burst to end.
		let timer: ReturnType<typeof setTimeout> | undefined;
		const reload = () => {
			clearTimeout(timer);
			timer = setTimeout(() => loadStock(ac.signal).catch(onError), 300);
		};
		const stops = (['spool', 'filament', 'vendor'] as const).map((r) => live.subscribe(r, {}, reload));
		return () => {
			ac.abort();
			for (const stop of unfollow) stop();
			clearTimeout(timer);
			for (const stop of stops) stop();
		};
	});

	let range = $derived(catalog && buildRange(catalog, filaments, spools, vendors));
	let shown = $derived(
		range &&
			filterRange(range, {
				search,
				onlyOwned,
				onlyAvailable,
				onlyLow,
				ordered: onlyOrdered ? orders.items : undefined
			})
	);
	// A search opens every group: a match inside a closed one would look like no match.
	let searching = $derived(search.trim() !== '');
	let colors = $derived(range?.products.flatMap((p) => p.colors) ?? []);
	let rows = $derived(range ? wishRows(range, wishes) : []);
	let buyable = $derived(cartRows(rows));
	let inStore = $derived(rows.filter((r) => r.variant.available));
	let orderRows = $derived(range ? wishRows(range, orders.items) : []);
	let parsed = $derived(parseOrder(orderText, range ?? { products: [], unlisted: [] }));
	const total = (list: { count: number }[]) => list.reduce((sum, r) => sum + r.count, 0);
	let wished = $derived(total(rows));
	// The oldest page decides how current the whole range is.
	let asOf = $derived(catalog?.products.map((p) => p.fetched).sort()[0]);

	const dateTime = (iso: string) =>
		new Date(iso).toLocaleString(getLocale(), { dateStyle: 'short', timeStyle: 'short' });
	const price = (v: StoreVariant) =>
		v.price === undefined
			? ''
			: v.price.toLocaleString(
					getLocale(),
					v.currency ? { style: 'currency', currency: v.currency } : undefined
				);
	// The weight is only worth the space where it isn't the usual 1 kg.
	const packaging = (v: StoreVariant) =>
		(v.packaging === 'refill' ? m['bambu.refill']() : m['bambu.spool']()) +
		(v.weight && v.weight !== 1000 ? ` ${weightAuto(v.weight)}` : '');
</script>

{#snippet stockLines(stock: Stock)}
	{#if stock.low}
		<a class="low" href={libraryHref('filament', stock.filaments[0].id)}>{m['reorder.badge']()}</a>
	{/if}
	{#if stock.spools > 0}
		<a class="stock" href={libraryHref('filament', stock.filaments[0].id)}>
			<strong>{weightAuto(stock.grams)}</strong> · {m['bambu.spools']({ count: stock.spools })}
		</a>
		<div class="locations">
			{stock.locations.map((l) => `${l.name || m['bambu.noLocation']()}: ${l.spools}`).join(' · ')}
		</div>
	{:else}
		<div class="stock empty">{m['bambu.none']()}</div>
	{/if}
{/snippet}

{#snippet counter(list: typeof wishlist, key: string, name: string)}
	{@const count = list.items[key] ?? 0}
	{@const field = `${list.key} ${key}`}
	<div class="wish" class:order={list === orders} role="group" aria-label={name}>
		<button type="button" aria-label={m['bambu.wishLess']()} onclick={() => list.set(key, count - 1)}>
			−
		</button>
		<input
			type="text"
			inputmode="numeric"
			aria-label={m['bambu.wishCount']({ name })}
			value={emptyField === field ? '' : count}
			oninput={(e) => typeCount(list, key, field, e.currentTarget)}
			onfocus={(e) => e.currentTarget.select()}
			onblur={() => leaveCount(list, key, field)}
			onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
		/>
		<button
			type="button"
			aria-label={m['bambu.wishMore']()}
			disabled={count >= MAX_WISH}
			onclick={() => list.set(key, count + 1)}
		>
			+
		</button>
	</div>
{/snippet}

{#snippet wish(key: string, name: string)}
	{#if wishes[key]}
		{@render counter(wishlist, key, name)}
	{:else}
		<button
			type="button"
			class="want"
			aria-label={m['bambu.wantName']({ name })}
			onclick={() => wishlist.set(key, 1)}>{m['bambu.want']()}</button
		>
	{/if}
{/snippet}

{#snippet group(key: string, name: string, head: Snippet, body: Snippet)}
	{@const id = groupId('bambu', key)}
	{@const open = searching || !collapsedGroups.has(id)}
	<section>
		<h2 class="group">
			<button
				type="button"
				class="fold"
				aria-expanded={open}
				disabled={searching}
				onclick={() => collapsedGroups.toggle(id)}
			>
				<span class="chevron" class:open><ChevronRight size={16} /></span>
				{name}
			</button>
			{@render head()}
		</h2>
		{#if open}{@render body()}{/if}
	</section>
{/snippet}

{#snippet productGroup({ product, colors }: RangeProduct)}
	{#snippet head()}
		<span class="hint">{colors.length}</span>
		<a
			class="store"
			href={product.url}
			target="_blank"
			rel="noreferrer"
			title={m['bambu.openProduct']({ name: product.name })}
			aria-label={m['bambu.openProduct']({ name: product.name })}
		>
			<ExternalLink size={16} />
		</a>
		<button
			type="button"
			class="refresh"
			title={m['bambu.refresh']({ name: product.name })}
			aria-label={m['bambu.refresh']({ name: product.name })}
			aria-busy={refreshing.has(product.slug)}
			disabled={refreshing.has(product.slug) || !!catalog?.paused_until}
			onclick={() => refresh(product.slug, product.name)}
		>
			<svg viewBox="0 0 24 24" aria-hidden="true">
				<path d="M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7" />
			</svg>
		</button>
		<span class="hint">{m['bambu.asOf']({ time: dateTime(product.fetched) })}</span>
	{/snippet}
	{#snippet body()}
		<div class="grid">
			{#each colors as { color, stock } (color.code)}
				{@const wanted = color.variants.reduce((sum, v) => sum + (wishes[v.url] ?? 0), 0)}
				{@const coming = color.variants.reduce((sum, v) => sum + (orders.items[v.url] ?? 0), 0)}
				<article
					class="tile"
					class:owned={stock.spools > 0}
					class:ordered={coming > 0}
					class:wanted={wanted > 0}
				>
					<Swatch
						colors={color.color_hexes.map((h) => '#' + h)}
						direction={color.multi_color_direction}
						size={34}
					/>
					<div class="body">
						{#if coming > 0}
							<div class="badge order">{m['bambu.ordered']()}: {coming}</div>
						{/if}
						{#if wanted > 0}
							<div class="badge">{m['bambu.wishlist']()}: {wanted}</div>
						{/if}
						<div class="name">{color.line ?? ''} {color.name} <span class="code">{color.code}</span></div>
						{@render stockLines(stock)}
						{#each color.variants as v (v.url)}
							<div class="offer">
								<a class:out={!v.available} href={v.url} target="_blank" rel="noreferrer">
									{packaging(v)}<br />
									{v.available ? price(v) : m['bambu.soldOut']()}
								</a>
								{@render wish(v.url, `${color.line ?? product.name} ${color.name}, ${packaging(v)}`)}
							</div>
						{/each}
					</div>
				</article>
			{/each}
		</div>
	{/snippet}
	{@render group(product.slug, product.name, head, body)}
{/snippet}

{#snippet unlistedHead()}
	<span class="hint">{m['bambu.unlistedHint']()}</span>
{/snippet}

<svelte:head><title>{m['bambu.title']()} | Spoolman</title></svelte:head>

<div class="page scroll-y">
	<div class="head">
		<h1 class="title">{m['bambu.title']()}</h1>
		{#if catalog?.enabled}
			<span class="hint">
				{m['bambu.summary']({
					owned: colors.filter((c) => c.stock.spools > 0).length,
					total: colors.length
				})}
			</span>
			<input
				class="search"
				type="search"
				placeholder={m['bambu.search']()}
				aria-label={m['bambu.search']()}
				bind:value={search}
			/>
			<span class="switch">
				<Toggle checked={onlyOwned} onchange={(v) => (onlyOwned = v)} ariaLabel={m['bambu.onlyOwned']()} />
				{m['bambu.onlyOwned']()}
			</span>
			<span class="switch">
				<Toggle
					checked={onlyAvailable}
					onchange={(v) => (onlyAvailable = v)}
					ariaLabel={m['bambu.onlyAvailable']()}
				/>
				{m['bambu.onlyAvailable']()}
			</span>
			<span class="switch">
				<Toggle checked={onlyLow} onchange={(v) => (onlyLow = v)} ariaLabel={m['bambu.onlyLow']()} />
				{m['bambu.onlyLow']()}
			</span>
			<span class="switch">
				<Toggle
					checked={onlyOrdered}
					onchange={(v) => (onlyOrdered = v)}
					ariaLabel={m['bambu.onlyOrdered']()}
				/>
				{m['bambu.onlyOrdered']()}
			</span>
		{/if}
	</div>

	{#if failed}
		<p class="notice" role="alert">{m['bambu.error']()}</p>
	{/if}
	{#if catalog && !catalog.enabled}
		<p class="notice">{m['bambu.disabled']()}</p>
	{:else if catalog && shown}
		{#if catalog.paused_until}
			<p class="notice">{m['bambu.paused']({ time: dateTime(catalog.paused_until) })}</p>
		{:else if catalog.pending > 0 || catalog.products.length === 0}
			<p class="notice">{m['bambu.pending']({ count: catalog.pending })}</p>
		{/if}

		{#if colors.length > 0}
			<details class="orders">
				<summary>{m['bambu.ordered']()} ({total(orderRows)})</summary>
				{#if orderRows.length > 0}
					<table>
						<tbody>
							{#each orderRows as row (row.variant.url)}
								<tr>
									<td>
										{row.material}
										{row.color.name} <span class="code">{row.color.code}</span><br />
										<span class="hint">{packaging(row.variant)}</span>
									</td>
									<td>
										{@render counter(
											orders,
											row.variant.url,
											`${row.material} ${row.color.name}, ${packaging(row.variant)}`
										)}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
					<p class="hint">{m['bambu.orderHint']()}</p>
				{/if}
				<label>
					{m['bambu.orderPaste']()}
					<textarea rows="5" bind:value={orderText}></textarea>
				</label>
				{#if parsed.unknown.length > 0}
					<p class="gone">{m['bambu.orderUnknown']({ lines: parsed.unknown.join('; ') })}</p>
				{/if}
				{#if parsed.spools > 0}
					<Button variant="primary" disabled={ordering} onclick={takeOrderText}>
						{m['bambu.orderAdd']({ count: parsed.spools })}
					</Button>
				{:else if orderText.trim() && parsed.unknown.length === 0}
					<p class="gone">{m['bambu.orderNothing']()}</p>
				{/if}
			</details>
		{/if}

		{#if listShown && rows.length > 0}
			<section class="list" bind:this={list}>
				<h2>{m['bambu.wishlist']()}</h2>
				<table>
					<thead>
						<tr>
							<th>{m['bambu.wishMaterial']()}</th>
							<th>{m['bambu.wishColor']()}</th>
							<th>{m['bambu.wishPackaging']()}</th>
							<th class="count">{m['bambu.wishNumber']()}</th>
						</tr>
					</thead>
					<tbody>
						{#each rows as row (row.variant.url)}
							<tr>
								<td>{row.material}</td>
								<td>{row.color.name} <span class="code">{row.color.code}</span></td>
								<td>
									{packaging(row.variant)}
									{#if !row.variant.available}<span class="gone">{m['bambu.soldOut']()}</span>{/if}
								</td>
								<td class="count">{row.count}</td>
							</tr>
						{/each}
					</tbody>
				</table>
				{#if buyable.length > 0}
					<Button variant="primary" onclick={() => window.open(cartLink(buyable), '_blank', 'noopener')}>
						{m['bambu.toStore']({ count: total(buyable) })}
					</Button>
				{/if}
				{#if inStore.length > 0}
					<Button
						variant="outline"
						disabled={ordering}
						onclick={() => putOnOrder(Object.fromEntries(inStore.map((r) => [r.variant.url, r.count])))}
					>
						{m['bambu.markOrdered']({ count: total(inStore) })}
					</Button>
				{/if}
				{#if buyable.length < rows.length}
					<p class="hint">{m['bambu.notInStore']({ count: rows.length - buyable.length })}</p>
				{/if}
				<details>
					<summary>{m['bambu.cartHelp']()}</summary>
					<p>{m['bambu.cartDrag']()}</p>
					<!-- Only good for dragging: a click here would run it on the wrong page. -->
					<Button variant="outline" href={bookmark} onclick={(e) => e.preventDefault()}>
						{m['bambu.cartBookmark']()}
					</Button>
					<p>{m['bambu.cartPhone']()}</p>
					<Button variant="outline" onclick={copyBookmark}>
						{copied ? m['bambu.cartCopied']() : m['bambu.cartCopy']()}
					</Button>
					<p>{m['bambu.cartUse']()}</p>
				</details>
			</section>
		{/if}

		{#each shown.products as entry (entry.product.slug)}
			{@render productGroup(entry)}
		{/each}

		{#if shown.unlisted.length > 0 && catalog.pending === 0}
			{#snippet unlistedBody()}
				<div class="grid">
					{#each shown.unlisted as { filament, stock } (filament.id)}
						<article class="tile" class:owned={stock.spools > 0}>
							<Swatch colors={filament.colors} direction={filament.multiColorDirection} size={34} />
							<div class="body">
								<div class="name">{filament.material} {filament.name}</div>
								{@render stockLines(stock)}
							</div>
						</article>
					{/each}
				</div>
			{/snippet}
			{@render group('unlisted', m['bambu.unlisted'](), unlistedHead, unlistedBody)}
		{/if}

		{#if colors.length > 0 && shown.products.length === 0 && shown.unlisted.length === 0}
			<p class="notice">{m['bambu.noMatch']()}</p>
		{/if}
		{#if asOf}
			<p class="hint">{m['bambu.asOf']({ time: dateTime(asOf) })}</p>
		{/if}
		{#if rows.length > 0}
			<div class="wishbar">
				<Button variant="primary" onclick={showList}>{m['bambu.makeList']({ count: wished })}</Button>
				<Button variant="outline" onclick={resetWishes}>{m['bambu.resetList']()}</Button>
			</div>
		{/if}
	{/if}
</div>

<style>
	.page {
		flex: 1;
		min-height: 0;
		padding: 20px 22px 40px;
	}
	.head {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 10px 16px;
		margin-bottom: 16px;
	}
	.title {
		margin: 0;
		font-weight: 700;
		font-size: 16px;
	}
	.hint {
		font-size: 12px;
		font-weight: 400;
		color: var(--text-dim);
	}
	.search {
		flex: 1 1 200px;
		max-width: 320px;
		padding: 7px 10px;
		font: inherit;
		font-size: 13px;
		color: var(--text);
		background: var(--input-bg);
		border: 1px solid var(--border-input);
		border-radius: var(--radius);
	}
	.switch {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 12.5px;
		color: var(--text-2);
	}
	.notice {
		margin: 0 0 16px;
		padding: 10px 12px;
		font-size: 13px;
		color: var(--text-2);
		background: var(--surface-2);
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
	}
	section {
		margin-bottom: 14px;
	}
	h2 {
		margin: 0 0 10px;
		font-size: 14px;
		font-weight: 600;
	}
	.group {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 4px 8px;
		margin: 0 0 10px;
		font-size: 14px;
		font-weight: 600;
	}
	.fold {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 34px;
		padding: 0 4px 0 0;
		font: inherit;
		color: var(--text);
		background: none;
		border: 0;
		cursor: pointer;
	}
	.fold:disabled {
		cursor: default;
	}
	.chevron {
		display: inline-flex;
		transition: transform 0.12s;
	}
	.chevron.open {
		transform: rotate(90deg);
	}
	.store,
	.refresh {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 30px;
		height: 30px;
		color: var(--text-2);
		background: var(--input-bg);
		border: 1px solid var(--border-input);
		border-radius: var(--radius);
		cursor: pointer;
	}
	.refresh:disabled {
		cursor: default;
		opacity: 0.5;
	}
	.refresh svg {
		width: 16px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.refresh[aria-busy='true'] svg {
		animation: turn 1s linear infinite;
	}
	@keyframes turn {
		to {
			transform: rotate(360deg);
		}
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
		gap: 8px;
	}
	.tile {
		display: flex;
		gap: 11px;
		padding: 10px;
		background: var(--surface-sunken);
		border: 1px solid var(--border-soft);
		border-radius: var(--radius-md);
	}
	.tile.owned {
		background: var(--surface-raised);
		border-color: var(--accent);
	}
	/* The border says "in stock", the tint "on the wish list", so a tile can say both. */
	.tile.wanted {
		background-image: linear-gradient(var(--wish-wash), var(--wish-wash));
	}
	.tile.wanted:not(.owned) {
		border: 1px dashed var(--wish);
	}
	.tile.ordered:not(.wanted) {
		background-image: linear-gradient(var(--order-wash), var(--order-wash));
	}
	.tile.ordered:not(.owned, .wanted) {
		border: 1px dashed var(--order);
	}
	.badge {
		align-self: flex-start;
		padding: 1px 7px;
		font-size: 11px;
		font-weight: 600;
		color: #fff;
		background: var(--wish-fill);
		border-radius: var(--radius-sm);
	}
	.badge.order {
		background: var(--order-fill);
	}
	.body {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 3px;
		font-size: 12.5px;
	}
	.name {
		font-weight: 600;
		color: var(--text);
	}
	.code {
		font-weight: 400;
		font-size: 11px;
		color: var(--text-dim);
	}
	.gone,
	.low {
		font-weight: 600;
		color: var(--danger);
	}
	.stock {
		color: var(--accent-soft);
	}
	.stock.empty,
	.locations {
		color: var(--text-dim);
	}
	.locations {
		font-size: 11.5px;
	}
	.offer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		margin-top: 4px;
		font-size: 11.5px;
	}
	.offer a {
		color: var(--text-2);
	}
	.offer a.out {
		color: var(--text-dim);
	}
	.want,
	.wish button,
	.wish input {
		height: 30px;
		font: inherit;
		color: var(--text);
		background: var(--input-bg);
		border: 1px solid var(--border-input);
		border-radius: var(--radius);
	}
	.want {
		padding: 0 10px;
		cursor: pointer;
	}
	.wish {
		display: flex;
		gap: 4px;
	}
	.wish button {
		width: 34px;
		font-size: 16px;
		cursor: pointer;
	}
	.wish button:disabled {
		cursor: default;
		opacity: 0.5;
	}
	.wish button,
	.wish input {
		border-color: var(--wish);
	}
	.wish.order button,
	.wish.order input {
		border-color: var(--order);
	}
	/* 16px keeps iOS from zooming in when the field is tapped. */
	.wish input {
		width: 44px;
		font-size: 16px;
		text-align: center;
	}
	.orders {
		max-width: 560px;
		margin-bottom: 14px;
		font-size: 13px;
	}
	.orders summary {
		padding: 8px 0;
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
	}
	.orders td {
		padding: 6px 18px 6px 0;
		border-bottom: 1px solid var(--border-soft);
	}
	.orders label {
		display: block;
		margin: 12px 0 8px;
		color: var(--text-2);
	}
	/* 16px for iOS, as above. */
	.orders textarea {
		display: block;
		box-sizing: border-box;
		width: 100%;
		margin-top: 6px;
		padding: 8px 10px;
		font: inherit;
		font-size: 16px;
		color: var(--text);
		background: var(--input-bg);
		border: 1px solid var(--border-input);
		border-radius: var(--radius);
	}
	.list details {
		margin-top: 12px;
		max-width: 560px;
		font-size: 13px;
		color: var(--text-2);
	}
	.list summary {
		cursor: pointer;
	}
	.list table {
		margin-bottom: 12px;
		border-collapse: collapse;
		font-size: 13px;
	}
	.list th,
	.list td {
		padding: 6px 18px 6px 0;
		text-align: left;
		border-bottom: 1px solid var(--border-soft);
	}
	.list th {
		font-weight: 600;
		color: var(--text-2);
	}
	.list .count {
		padding-right: 0;
		text-align: right;
	}
	.wishbar {
		/* Over the page's bottom padding, right down to the footer. */
		position: sticky;
		bottom: -40px;
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin: 16px -22px -40px;
		padding: 10px 22px;
		background: var(--surface);
		border-top: 1px solid var(--border);
	}
	a {
		text-decoration: none;
	}
	a:hover {
		text-decoration: underline;
	}
</style>
