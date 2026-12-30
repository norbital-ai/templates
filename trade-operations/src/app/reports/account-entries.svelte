<script lang="ts">
	// The entries behind what a customer owes or a supplier is owed: their order and who has it, how late each is, what
	// was taken off it and what is left.
	import type { Snippet } from 'svelte';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Table, format, label, sum_money, type Col, type Kind } from '@norbital-ai/ui';
	import { Inline } from '@norbital-ai/ui/layout';
	import { lateness, type AgedEntry } from '../../service/accounts/+service.js';
	import AgingName from '../../lib/ui/aging-name.svelte';
	import ListState from '../../lib/ui/list-state.svelte';
	import { exportAction } from '../../lib/xlsx.js';

	type Shown = AgedEntry & {
		readonly kind_name: string;
		readonly age: string | null;
		readonly taken_by: string | null;
	};
	type Field =
		| 'reference'
		| 'kind_name'
		| 'party_name'
		| 'order_number'
		| 'staff_name'
		| 'dated_on'
		| 'delivered_on'
		| 'due_on'
		| 'days_overdue'
		| 'age'
		| 'settlement'
		| 'balance'
		| 'applied'
		| 'left'
		| 'taken_by'
		| 'credit'
		| 'unapplied';
	let {
		ctx,
		direction,
		on,
		key,
		entries,
		failure,
		fields,
		title = false,
		trailing,
		summary,
		description,
		nothing
	}: {
		ctx: PageContext<'manager' | 'finance'>;
		direction: 'sales' | 'purchasing';
		on: PlainDate;
		/** Names the table in the URL and the exported file. */
		key: string;
		/** `null` while they load or when that failed. */
		entries: readonly AgedEntry[] | null;
		failure: string | null;
		/** The columns, in order. The ledger follows by itself where there are several. */
		fields: readonly Field[];
		/** Heading rendered in the unified toolbar row (`false` inside a sheet whose own header names it). */
		title?: string | false;
		/** Scope controls placed at the right edge of the unified toolbar row. */
		trailing?: Snippet | undefined;
		/** Roll-up metric strip rendered directly beneath the toolbar and above the table. */
		summary?: Snippet | undefined;
		description: string;
		/** What is said when there are none. */
		nothing: string;
	} = $props();

	const shown = $derived<readonly Shown[]>(
		(entries ?? []).map((row) => ({
			...row,
			kind_name: ctx.t(`reports.aging.kind.${row.kind}`),
			age: row.bucket === 'unapplied' ? null : ctx.t(`reports.aging.${row.bucket}`),
			taken_by:
				row.taken
					.map(
						({ reference, amount }) =>
							`${reference} ${format({ kind: 'money', currency: row.currency }, amount, { locale: ctx.locale, currency: row.currency })}`
					)
					.join(', ') || null
		}))
	);
	const dateKind: Kind = { kind: 'date', optional: true };
	const money = (field: 'balance' | 'applied' | 'left' | 'credit' | 'unapplied') => ({
		field,
		kind: { kind: 'money', currency: 'currency', optional: true } as const,
		align: 'end' as const,
		label: ctx.t(
			field === 'unapplied' ? `reports.aging.${direction}.unapplied` : `reports.aging.${field}`
		)
	});
	const known = $derived<Readonly<Record<Field, Col<Shown>>>>({
		reference: { field: 'reference', label: ctx.t('reports.aging.reference'), cell: entryName },
		kind_name: { field: 'kind_name', label: ctx.t('reports.aging.kind') },
		party_name: { field: 'party_name', label: ctx.t(`reports.trade.party.${direction}`) },
		order_number: { field: 'order_number', label: ctx.t('models.orders.singular') },
		staff_name: { field: 'staff_name', label: ctx.t(`reports.trade.staff.${direction}`) },
		dated_on: { field: 'dated_on', label: ctx.t('reports.aging.dated_on'), kind: dateKind },
		delivered_on: {
			field: 'delivered_on',
			label: ctx.t(`reports.aging.${direction}.moved_on`),
			kind: dateKind
		},
		due_on: { field: 'due_on', label: label(ctx, 'orders', 'due_on'), kind: dateKind },
		days_overdue: {
			field: 'days_overdue',
			label: ctx.t('reports.aging.days_overdue'),
			kind: { kind: 'int', optional: true },
			align: 'end'
		},
		age: { field: 'age', label: ctx.t('reports.aging.age') },
		settlement: { field: 'settlement', label: ctx.t('reports.aging.settlement') },
		balance: money('balance'),
		applied: money('applied'),
		left: money('left'),
		taken_by: { field: 'taken_by', label: ctx.t('reports.aging.basis') },
		credit: money('credit'),
		unapplied: money('unapplied')
	});
	/** Columns that take no room while they have nothing in them. */
	const sparse: readonly Field[] = ['taken_by', 'credit', 'unapplied'];
	const columns = $derived<readonly Col<Shown>[]>([
		...fields
			.filter((field) => !sparse.includes(field) || shown.some((row) => row[field] !== null))
			.map((field) => known[field]),
		...(new Set(shown.map((row) => row.ledger_name)).size > 1
			? [{ field: 'ledger_name' as const, label: ctx.t('reports.aging.ledger') }]
			: [])
	]);
</script>

{#snippet entryName({ row }: { row: Shown })}
	<Inline align="center" gap="xs">
		<AgingName {ctx} name={row.reference} concerns={lateness(row.days_overdue)} />
		{#if !row.audited && row.kind !== 'order'}
			<Badge variant="warning">{ctx.t('models.transactions.fields.status.draft')}</Badge>
		{/if}
	</Inline>
{/snippet}

<Table
	{ctx}
	layout="grid"
	of={shown}
	{key}
	{columns}
	selection_matrix_aggregation={{
		balance: sum_money(ctx.t('reports.aging.balance')),
		left: sum_money(ctx.t('reports.aging.left')),
		credit: sum_money(ctx.t('reports.aging.credit')),
		unapplied: sum_money(ctx.t(`reports.aging.${direction}.unapplied`))
	}}
	on_open={(row) => {
		if (row.order) ctx.open('orders', row.order);
		else if (row.kind !== 'order') ctx.open('account_entries', row.id);
	}}
	toolbar={{
		title,
		...(trailing ? { trailing } : {}),
		description,
		new: false,
		export: true,
		actions: exportAction(ctx.t('reports.export_all'), key.replaceAll('_', '-'), on, columns, shown)
	}}
	{summary}
>
	{#snippet empty()}
		<ListState {ctx} {failure} loading={!entries} title={nothing} />
	{/snippet}
</Table>
