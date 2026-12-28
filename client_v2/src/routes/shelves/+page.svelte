<script lang="ts">
	import Button from '$components/Button.svelte';
	import { spoolSource } from '$lib/api/spoolSource';
	import { qrPathData } from '$lib/labels/qr';
	import { locationCode } from '$lib/utils/move';
	import * as m from '$lib/paraglide/messages';

	// Codes to print and stick on shelves, for moving spools with the scanner.

	let locations = $state.raw<string[]>([]);
	let failed = $state(false);
	let extra = $state('');
	let excluded = $state.raw<string[]>([]);

	$effect(() => {
		spoolSource
			.locationChoices()
			.then((list) => (locations = list))
			.catch((e) => {
				console.error('Failed to load locations', e);
				failed = true;
			});
	});

	function add(e: SubmitEvent) {
		e.preventDefault();
		const name = extra.trim();
		if (name && !locations.includes(name)) locations = [...locations, name];
		excluded = excluded.filter((l) => l !== name);
		extra = '';
	}
	function toggle(name: string) {
		excluded = excluded.includes(name) ? excluded.filter((l) => l !== name) : [...excluded, name];
	}
</script>

<svelte:head><title>{m['shelves.title']()} | Spoolman</title></svelte:head>

<div class="page">
	<div class="head noprint">
		<h1>{m['shelves.title']()}</h1>
		<Button onclick={() => window.print()} disabled={locations.length === excluded.length}
			>{m['shelves.print']()}</Button
		>
	</div>
	<p class="hint noprint">{m['shelves.hint']()}</p>
	<form class="noprint" onsubmit={add}>
		<input
			bind:value={extra}
			maxlength="64"
			placeholder={m['shelves.new']()}
			aria-label={m['shelves.new']()}
		/>
		<Button variant="outline" type="submit" disabled={!extra.trim()}>{m['shelves.add']()}</Button>
	</form>
	{#if failed}<p role="alert">{m['shelves.error']()}</p>{/if}

	<div class="codes">
		{#each locations as name (name)}
			<label class="code" class:off={excluded.includes(name)}>
				<input
					class="noprint"
					type="checkbox"
					checked={!excluded.includes(name)}
					onchange={() => toggle(name)}
				/>
				<svg viewBox="-4 -4 38 38" role="img" aria-label={locationCode(name)}>
					<path d={qrPathData(locationCode(name), 'M', 30)} />
				</svg>
				<span>{name}</span>
			</label>
		{/each}
	</div>
</div>

<style>
	.page {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 20px 22px 40px;
	}
	.head,
	form {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-bottom: 12px;
	}
	h1 {
		margin: 0;
		font-size: 16px;
	}
	.hint {
		margin: 0 0 14px;
		font-size: 12.5px;
		color: var(--text-muted);
	}
	form input {
		flex: 0 1 260px;
		min-width: 0;
		padding: 7px 10px;
		font: inherit;
		font-size: 13px;
		color: var(--text);
		background: var(--input-bg);
		border: 1px solid var(--border-input);
		border-radius: var(--radius);
	}
	.codes {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
	}
	/* White even in the dark theme: this is what comes out of the printer. */
	.code {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 40mm;
		padding: 2mm;
		color: #000;
		background: #fff;
		border: 1px dashed #999;
		font-size: 11pt;
		font-weight: 600;
		text-align: center;
		overflow-wrap: anywhere;
		cursor: pointer;
	}
	.code.off {
		opacity: 0.35;
	}
	.code input {
		position: absolute;
		top: 6px;
		left: 6px;
	}
	svg {
		width: 34mm;
		height: 34mm;
	}
	@media print {
		.noprint,
		.code.off,
		:global(.app > :not(main)) {
			display: none !important;
		}
		:global(.app),
		:global(.app > main) {
			display: block !important;
			height: auto !important;
			background: #fff !important;
		}
		.page {
			padding: 0;
			overflow: visible;
		}
		.code {
			break-inside: avoid;
		}
	}
</style>
