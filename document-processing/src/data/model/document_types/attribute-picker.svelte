<script lang="ts">
	import type { PageContextFor } from '@norbital-ai/fuselage/page';
	import { Combobox } from '@norbital-ai/ui';

	let {
		ctx,
		id,
		table,
		value,
		disabled,
		on_change
	}: {
		ctx: PageContextFor<{ query: { lookup_entries: 'default' } }>;
		id: string;
		table: string;
		value: string | null;
		disabled: boolean;
		on_change(next: string | null): void;
	} = $props();

	const entries = $derived(
		table === ''
			? null
			: ctx.query.lookup_entries({
					name: 'default',
					where: { table_id: { is: { key: { eq: table } } } },
					omit: ['code', 'label'],
					limit: 200
				})
	);
	const more = $derived(entries?.current !== undefined && entries.current.next !== null);
	let search = $state('');
	const options = $derived.by(() => {
		const typed = search.trim();
		const known = (entries?.current?.rows ?? [])
			.flatMap((entry) => Object.keys(entry.attributes ?? {}))
			.toSorted();
		return [...new Set([...known, value?.trim() ?? '', typed])]
			.filter((name) => name !== '' && name.toLowerCase().includes(typed.toLowerCase()))
			.map((name) => ({ value: name, label: name }));
	});
</script>

{#snippet entriesNote()}
	<p class="text-meta">
		{ctx.t('type.attribute_more', { count: entries?.current?.rows.length ?? 0 })}
	</p>
{/snippet}

<Combobox
	{id}
	{options}
	{value}
	aria-label={ctx.t('type.attribute')}
	clearable
	{disabled}
	on_search={(query) => (search = query)}
	{on_change}
	{...more ? { footer: entriesNote } : {}}
/>
