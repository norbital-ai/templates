<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { RecordShell, Table, type Col, type ColumnsIn, type RowIn } from '@norbital-ai/ui';
	import * as ReadonlyArray from 'effect/Array';
	import * as Predicate from 'effect/Predicate';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'lookup_tables'>; ctx: ModelPageContext<'lookup_tables'> } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const configCtx = $derived(ctx.for('configuration'));

	const formatAttributes = (attributes: unknown) => {
		if (!Predicate.isObject(attributes) || ReadonlyArray.isArray(attributes)) return '—';
		const entries = Object.entries(attributes);
		return entries.length === 0
			? '—'
			: entries.map(([name, value]) => `${name}: ${String(value)}`).join(' · ');
	};

	const entryColumns: readonly Col<RowIn<'lookup_entries'>, ColumnsIn<'lookup_entries'>>[] = [
		'code',
		'label',
		{ field: 'attributes', cell: attributesCell }
	];
</script>

{#snippet attributesCell({ value }: { value: unknown })}
	<span class="truncate tabular-nums">{formatAttributes(value)}</span>
{/snippet}

{#snippet entries()}
	{#if record !== null}
		<Table
			{ctx}
			of="lookup_entries"
			hidden_where={{ table_id: { eq: record.id } }}
			order_by={{ code: 'asc' }}
			toolbar={{
				title: false,
				context: { table_id: record.id },
				...(configCtx !== null
					? {
							new: () =>
								configCtx.open('lookup_entries', 'new', { values: { table_id: record.id } })
						}
					: { new: false })
			}}
			columns={entryColumns}
		/>
	{/if}
{/snippet}

{#if record === null}
	<RecordShell
		{ctx}
		of="lookup_tables"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
	/>
{:else}
	<RecordShell
		{ctx}
		of="lookup_tables"
		id={record.id}
		subtitle={['key']}
		fields={['name', 'description']}
		tabs={[
			{
				name: 'entries',
				title: ctx.t('models.lookup_entries.label'),
				icon: 'lucide:list',
				body: entries
			}
		]}
	/>
{/if}
