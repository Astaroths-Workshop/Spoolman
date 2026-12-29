<script lang="ts">
	import { resolve } from '$app/paths';
	import Button from './Button.svelte';
	import { spoolSource } from '$lib/api/spoolSource';
	import { inventory } from '$lib/stores/inventory.svelte';
	import type { Filament, Spool } from '$lib/types';
	import { linkedLocation } from '$lib/utils/barcode';
	import { weightAuto } from '$lib/utils/format';
	import { filamentLabel } from '$lib/utils/library';
	import { moveSources, parseLocationCode, type MoveSource } from '$lib/utils/move';
	import { parseSpoolCode } from '$lib/utils/spoolCode';
	import * as m from '$lib/paraglide/messages';

	// The scanner's "move" mode: scan a spool or its box, then the shelf it goes to. The shelf can
	// be tapped instead, and so can the one it came from if the box alone doesn't tell.

	let { onnavigate }: { onnavigate: () => void } = $props();

	let held = $state.raw<{ code: string; filament: Filament; sources: MoveSource[] } | null>(null);
	let from = $state('');
	let locations = $state.raw<string[]>([]);
	let done = $state.raw<{ spool: Spool; name: string; to: string } | null>(null);
	let problem = $state('');
	let busy = $state(false);

	let source = $derived(held?.sources.find((s) => s.location === from));
	let spool = $derived(source?.spools[0]);

	const placeName = (location: string) => location || m['bambu.noLocation']();
	const nameOf = (f: Filament) =>
		`${f.material} ${filamentLabel(f, inventory.vendorById(f.vendorId))}`.trim();

	$effect(() => {
		spoolSource
			.locationChoices()
			.then((list) => (locations = list))
			.catch((e) => console.error('Failed to load locations', e));
	});

	// The camera reports a code for as long as it is in view, often the box and the shelf in turns.
	// Each counts once, or the next box would follow the first. Gone for a moment, it counts anew.
	const GONE_MS = 1500;
	const lastSeen: Record<string, number> = {};
	function isNew(code: string): boolean {
		const now = Date.now();
		const fresh = now - (lastSeen[code] ?? 0) > GONE_MS;
		lastSeen[code] = now;
		return fresh;
	}

	/** Anything the scanner read, whether QR code or barcode. */
	export async function scan(code: string, isBarcode: boolean) {
		const shelf = isBarcode ? null : parseLocationCode(code);
		// A shelf that is in view before the box still counts once the box is recognized.
		if (busy || (shelf !== null && !spool && !done)) {
			if (!busy && !lastSeen[code]) problem = m['move.spoolFirst']();
			return;
		}
		if (!isNew(code) || code === held?.code) return;
		if (shelf !== null) {
			if (spool) await moveTo(shelf);
			return;
		}
		busy = true;
		try {
			await pickUp(code, isBarcode);
		} catch (e) {
			console.error('Failed to look up a scanned code', e);
			problem = m['scanner.error.lookup']();
		} finally {
			busy = false;
		}
	}

	async function pickUp(code: string, isBarcode: boolean) {
		const ref = isBarcode ? null : parseSpoolCode(code);
		if (!isBarcode && !ref) return; // somebody else's QR code
		let filament: Filament | undefined;
		let spools: Spool[];
		if (ref?.kind === 'spool') {
			const one = await spoolSource.fetchSpool(ref.id);
			filament = one && (await spoolSource.fetchFilament(one.filamentId));
			spools = one ? [one] : [];
		} else {
			filament = ref
				? await spoolSource.fetchFilament(String(ref.id))
				: await spoolSource.findFilamentByBarcode(code);
			spools = filament ? await spoolSource.spoolsOfFilament(filament.id) : [];
		}
		held = null;
		done = null;
		problem = '';
		if (!filament) {
			problem = isBarcode ? m['move.unknownBarcode']({ code }) : m['move.unknownSpool']();
			return;
		}
		const sources = moveSources(spools);
		if (sources.length === 0) {
			problem = m['move.noSpool']({ name: nameOf(filament) });
			return;
		}
		// Refills and spools of one color differ in their barcode and usually in their shelf.
		const usual = isBarcode ? linkedLocation(filament, code) : '';
		held = { code, filament, sources };
		from = sources.some((s) => s.location === usual) ? usual : sources[0].location;
	}

	async function moveTo(to: string) {
		if (!held || !spool || busy) return;
		const moved = spool;
		if (moved.location === to) {
			problem = m['move.alreadyThere']({ location: placeName(to) });
			return;
		}
		if (await save(moved, to)) {
			done = { spool: moved, name: nameOf(held.filament), to };
			held = null;
		}
	}

	async function undo() {
		if (done && !busy && (await save(done.spool, done.spool.location))) done = null;
	}

	async function save(which: Spool, location: string): Promise<boolean> {
		busy = true;
		problem = '';
		try {
			await spoolSource.saveSpool(which.id, { location });
			return true;
		} catch (e) {
			console.error('Failed to move a spool', e);
			problem = m['move.failed']();
			return false;
		} finally {
			busy = false;
		}
	}
</script>

<div class="move" aria-live="polite">
	{#if problem}<p class="problem" role="alert">{problem}</p>{/if}
	{#if held && spool}
		<p class="what">
			<strong>{nameOf(held.filament)}</strong>
			<span class="dim">#{spool.id} · {weightAuto(spool.remaining)}</span>
		</p>
		<div class="row">
			<span class="label">{m['move.from']()}</span>
			{#each held.sources as s (s.location)}
				<button
					class="chip"
					aria-pressed={s.location === from}
					onclick={() => (from = s.location)}
					disabled={busy}
				>
					{placeName(s.location)} ({s.spools.length})
				</button>
			{/each}
		</div>
		<div class="row">
			<span class="label">{m['move.to']()}</span>
			{#each [...new Set([...locations, ''])].filter((l) => l !== from) as l (l)}
				<button class="chip target" onclick={() => moveTo(l)} disabled={busy}>{placeName(l)}</button>
			{/each}
		</div>
		<p class="dim">{m['move.scanShelf']()}</p>
	{:else if done}
		<p class="what">
			✓ <strong>{done.name}</strong> <span class="dim">#{done.spool.id}</span><br />
			{placeName(done.spool.location)} → {placeName(done.to)}
		</p>
		<div class="row">
			<Button variant="outline" onclick={undo} disabled={busy}>{m['move.undo']()}</Button>
			<span class="dim">{m['move.next']()}</span>
		</div>
	{:else}
		<p class="dim">
			{m['move.start']()}
			<a href={resolve('/shelves')} onclick={onnavigate}>{m['shelves.title']()}</a>
		</p>
	{/if}
</div>

<style>
	.move {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px 20px 0;
		font-size: 13px;
	}
	p {
		margin: 0;
	}
	.dim {
		font-size: 12.5px;
		color: var(--text-muted);
	}
	.problem {
		padding: 8px 10px;
		background: var(--surface-2);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius);
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.label {
		min-width: 34px;
		color: var(--text-muted);
	}
	.chip {
		padding: 8px 12px;
		font: inherit;
		color: var(--text);
		background: var(--input-bg);
		border: 1px solid var(--border-input);
		border-radius: var(--radius);
		cursor: pointer;
	}
	.chip[aria-pressed='true'],
	.chip.target:hover {
		border-color: var(--accent);
		background: var(--accent-wash);
	}
	.chip:disabled {
		opacity: 0.55;
	}
	a {
		color: var(--accent-link);
	}
</style>
