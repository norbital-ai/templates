<script lang="ts">
	// Who in logistics looks after each brand. Every brand the products carry is listed, so nobody types a brand's
	// name: a handler is picked from the logistics team, and an order is then given the handler of its products' brands.
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, Table, use_act, type Col } from '@norbital-ai/ui';
	import ListState from '../../lib/ui/list-state.svelte';
	import {
		brandHandlerRows,
		brandHandlersRead,
		logisticsPeople,
		type BrandRow
	} from './brand-handlers.js';

	let { ctx }: { ctx: PageContext } = $props();
	const read = ctx.query(brandHandlersRead);
	const rows = $derived(read.current ? brandHandlerRows(read.current) : null);
	const people = $derived(read.current ? logisticsPeople(read.current) : []);
	const save = use_act(ctx);
	const grant = $derived(ctx.catalog?.brand_logistics);
	const editable = $derived(Boolean(grant?.create && grant.update && grant.delete));
	const give = (row: BrandRow, handler: Id<'sys_user'> | null) => {
		if (row.entry === null) {
			if (handler !== null)
				save.run(
					ctx.act({ 'brand_logistics.create': [{ brand: row.brand, logistics_handler: handler }] })
				);
		} else if (handler === null)
			save.run(ctx.act({ 'brand_logistics.delete': [{ target: row.entry }] }));
		else
			save.run(
				ctx.act({
					'brand_logistics.update': [{ target: row.entry, set: { logistics_handler: handler } }]
				})
			);
	};
	const columns = $derived<readonly Col<BrandRow>[]>([
		{ field: 'brand', label: ctx.t('models.brand_logistics.fields.brand') },
		{ field: 'other_names', label: ctx.t('settings.brands.other_names') },
		{
			field: 'products',
			label: ctx.t('models.products.label'),
			kind: { kind: 'int' },
			align: 'end',
			width: 120
		},
		{
			field: 'handler_name',
			label: ctx.t('models.brand_logistics.fields.logistics_handler'),
			width: 280,
			cell: handlerCell
		}
	]);
</script>

{#snippet handlerCell({ row }: { row: BrandRow })}
	<Combobox
		clearable
		disabled={!editable || save.pending}
		options={people}
		value={row.handler}
		{...row.handler_name === '' ? {} : { display: row.handler_name }}
		placeholder={ctx.t('settings.brands.no_handler')}
		aria-label={`${row.brand} · ${ctx.t('models.brand_logistics.fields.logistics_handler')}`}
		on_change={(next) => give(row, next)}
	/>
{/snippet}

<Table
	{ctx}
	of={rows ?? []}
	key="brand_handlers"
	{columns}
	toolbar={{ title: false, description: ctx.t('settings.brands.description'), new: false }}
>
	{#snippet empty()}
		<ListState
			{ctx}
			failure={read.error?.message ?? null}
			loading={!rows}
			title={ctx.t('settings.brands.empty')}
		/>
	{/snippet}
</Table>
