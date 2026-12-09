<!--
@component
A Word, Excel or text file beside its values: its words or sheets on a plain page, the selected value's words marked.
-->
<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { EmptyState, Spinner } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { observe_once } from '@norbital-ai/ui/effect';
	import { Center } from '@norbital-ai/ui/layout';
	import { Option, Schema } from 'effect';

	let {
		ctx,
		source,
		quote
	}: { ctx: PageContext; source: Id<'source_files'>; quote: string | null } = $props();

	const Sheets = Schema.Struct({
		sheets: Schema.Array(
			Schema.Struct({
				name: Schema.optionalKey(Schema.String),
				columns: Schema.Array(Schema.String),
				rows: Schema.Array(Schema.Array(Schema.Json))
			})
		)
	});
	const escape = (text: string) =>
		text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
	const cells = (row: readonly unknown[], tag: 'td' | 'th') =>
		`<tr>${row.map((cell) => `<${tag}>${escape(cell == null ? '' : String(cell))}</${tag}>`).join('')}</tr>`;

	const shown = observe_once(() => ctx.run('show_source', { source }));
	const body = $derived.by(() => {
		const { html, sheets } = shown.current ?? {};
		if (html != null) return html;
		return Option.match(Schema.decodeUnknownOption(Sheets)(sheets), {
			onNone: () => (sheets == null ? '' : `<pre>${escape(JSON.stringify(sheets, null, 2))}</pre>`),
			onSome: (book) =>
				book.sheets
					.map(
						(sheet) =>
							`<h3>${escape(sheet.name ?? '')}</h3><table>${cells(sheet.columns, 'th')}${sheet.rows
								.map((row) => cells(row, 'td'))
								.join('')}</table>`
					)
					.join('')
		});
	});
	/** The file runs no script: the frame is sandboxed, and only this page reaches into it. */
	const page = $derived(
		`<!doctype html><meta charset="utf-8"><style>body{font:14px/1.5 system-ui,sans-serif;margin:1.5rem;color:#111;background:#fff}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.25rem .5rem;text-align:left}[data-marked]{background:#fde68a}</style>${body}`
	);

	let frame = $state<HTMLIFrameElement | null>(null);
	let loads = $state(0);
	const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
	watch([() => quote, () => loads], ([words]) => {
		const held = frame?.contentDocument;
		if (held == null) return;
		for (const one of held.querySelectorAll('[data-marked]')) one.removeAttribute('data-marked');
		if (words === null || bare(words) === '') return;
		// the innermost element that holds the words
		const found = [...held.body.querySelectorAll('*')].findLast((one) =>
			bare(one.textContent ?? '').includes(bare(words))
		);
		found?.setAttribute('data-marked', '');
		found?.scrollIntoView({ block: 'center' });
	});
</script>

{#if shown.error !== undefined}
	<EmptyState
		title={ctx.t('viewer.failed')}
		hint={shown.error.message}
		icon="alert"
		tone="danger"
		size="fill"
	/>
{:else if shown.loading}
	<Center><Spinner class="size-5" /></Center>
{:else}
	<iframe
		bind:this={frame}
		title={ctx.t('viewer.files')}
		sandbox="allow-same-origin"
		srcdoc={page}
		class="block size-full border-0 bg-white"
		onload={() => (loads += 1)}
	></iframe>
{/if}
