<script lang="ts">
	import { fork } from '@norbital-ai/ui/effect';
	import ReportScope from './report-scope.svelte';
	// Commission: what each salesperson earns for the month from net cash receipts against linked sales invoices, line by line, what is
	// still pending and why, and whether the month's statement is approved.
	import CommissionEstimates from './commission-estimates.svelte';
	import type { Snippet } from 'svelte';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal, Effect } from 'effect';
	import {
		Badge,
		confirm_action,
		use_act,
		Dialog,
		EmptyState,
		Form,
		RowMenu,
		Show,
		Table,
		TableSkeleton,
		Tabs,
		label,
		open_record,
		sum_money,
		type Col,
		type Kind,
		type ShowProps
	} from '@norbital-ai/ui';
	import { Bound, Stack } from '@norbital-ai/ui/layout';
	import { cachedReport, viewerCacheKey, watermarkOf } from '../../../lib/report-cache.svelte.js';
	import { commissionBoardCache } from '../../../lib/report-caches.js';
	import {
		boardPeriodRead,
		completeCommissionBoardFromPeriod,
		monthOf
	} from '../../../lib/monthly-commission.js';
	import { displayUnit } from '../../../lib/unit-display.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';

	let {
		ctx,
		period: month,
		scope
	}: { ctx: PageContext; period: PlainDate; scope?: Snippet } = $props();
	const day = ctx.clock('day');
	const period = $derived(monthOf(month));
	const commercial = $derived(ctx.catalog?.source_sales_lines?.output === 'commercial');
	const request = $derived(boardPeriodRead(period, undefined, 200, commercial));
	const first = $derived(ctx.query(request));
	const emptyMessage = $derived(
		first.current?.source_payments.rows.length
			? ctx.t('reports.commission.no_eligible_cash')
			: ctx.t('reports.commission.empty')
	);
	type Board = Effect.Success<ReturnType<typeof completeCommissionBoardFromPeriod>>;
	const boardState = cachedReport(commissionBoardCache, {
		key: () =>
			first.current
				? `commission:${viewerCacheKey(ctx)}:${commercial ? 'c' : 'f'}:${period}`
				: null,
		watermark: () => watermarkOf(first.current),
		load: () => {
			const answer = first.current;
			return answer
				? completeCommissionBoardFromPeriod(ctx, request, answer, period, commercial)
				: Effect.succeed([]);
		}
	});
	const board = $derived(boardState.current ?? null);
	const failed = $derived(
		boardState.error === undefined ? null : ctx.t('errors.commission_incomplete')
	);
	let view = $state<'salespeople' | 'lines' | 'orders' | 'drafts'>('salespeople');
	let selection = $state<Board[number] | null>(null);
	const people = $derived(
		board?.map((row) => {
			// a basis quantity adds only within one basis unit (tonnes); several units list each
			const units = [
				...Map.groupBy(
					row.lines.filter((line) => line.basis_quantity !== null),
					(line) => displayUnit(line.basis_unit, ctx.locale) || line.basis_unit
				)
			];
			return {
				...row,
				outstanding: row.state === 'paid' ? null : row.amount,
				paid_amount: row.state === 'paid' ? row.amount : null,
				basis_quantity: units
					.map(
						([unit, lines]) =>
							`${BigDecimal.format(BigDecimal.sumAll(lines.map((line) => BigDecimal.fromStringUnsafe(line.basis_quantity ?? '0'))))} ${unit}`
					)
					.join(' · '),
				state_label: ctx.t(`reports.commission_ack.${row.state}`)
			};
		}) ?? []
	);
	const lines = $derived(
		board?.flatMap((row) =>
			row.lines.map((line) => ({
				...line,
				basis_unit_display: displayUnit(line.basis_unit, ctx.locale),
				owner_name: row.owner_name,
				currency: row.currency,
				review_label: line.review ? ctx.t(`reports.commission.${line.review}`) : null,
				reason_label: ctx.t(`reports.commission.${line.reason}`)
			}))
		) ?? []
	);
	const moneyKind: Kind = { kind: 'money', currency: 'currency', optional: true };
	const recordPayment = use_act(ctx);
	function pay(row: (typeof people)[number]) {
		const statement = row.latest_statement;
		if (!statement || recordPayment.pending || row.state !== 'current' || !row.amount) return;
		const orders = [...new Set(row.lines.map((l) => l.order))];
		const body = ctx.t('reports.commission.paid_confirm', {
			name: row.owner_name,
			currency: row.currency,
			amount: row.amount,
			count: String(orders.length)
		});
		fork(
			Effect.gen(function* () {
				const ok = yield* confirm_action({
					title: ctx.t('reports.commission.mark_paid'),
					body,
					cancel_label: ctx.t('component.cancel'),
					confirm_label: ctx.t('reports.commission.mark_paid')
				});
				if (ok)
					recordPayment.run(
						ctx.act({ 'commission_payouts.create': orders.map((order) => ({ statement, order })) })
					);
			})
		);
	}
</script>

{#snippet badge({ value }: { value: ShowProps['value'] })}<Badge variant="outline">
		{String(value ?? '—')}
	</Badge>{/snippet}
{#snippet reviewBadge({ value }: { value: ShowProps['value'] })}
	{#if value}<Badge variant="warning">{String(value)}</Badge>{:else}—{/if}
{/snippet}
{#snippet approveAction(row: (typeof people)[number])}
	{#if row.state === 'current' && ctx.catalog?.commission_payouts?.create && row.amount && BigDecimal.isPositive(BigDecimal.fromStringUnsafe(row.amount))}
		<RowMenu
			{ctx}
			actions={[{ label: ctx.t('reports.commission.mark_paid'), run: () => pay(row) }]}
		/>
	{:else if ctx.catalog?.commission_statements?.create && row.order_count > 0 && ['unacknowledged', 'changed'].includes(row.state)}
		<RowMenu
			{ctx}
			actions={[
				{
					label: ctx.t('component.commission_acknowledge'),
					run: () => {
						selection = row;
					}
				}
			]}
		/>
	{/if}
{/snippet}
{#snippet salespeopleTab()}
	{@const peopleColumns: readonly Col<(typeof people)[number]>[] = [
		{ field: 'owner_name', label: label(ctx, 'orders', 'owner_name') },
		{ field: 'currency', label: label(ctx, 'orders', 'currency') },
		{
			field: 'order_count',
			label: label(ctx, 'commission_statements', 'order_count'),
			kind: { kind: 'int' },
			align: 'end'
		},
		{ field: 'basis_quantity', label: ctx.t('reports.commission.basis_quantity'), align: 'end' },
		{ field:'outstanding',label:ctx.t('reports.commission.outstanding'),kind:moneyKind,align:'end'},
 {field:'paid_amount',label:ctx.t('reports.commission.paid_amount'),kind:moneyKind,align:'end'},
 {field:'paid_at',label:ctx.t('reports.commission.recorded_on'),kind:{kind:'instant',optional:true}},
		{
			field: 'latest_amount',
			label: ctx.t('component.commission_previous'),
			kind: moneyKind,
			align: 'end'
		},
		{
			field: 'unresolved_lines',
			label: ctx.t('component.commission_unresolved_items'),
			kind: { kind: 'int' },
			align: 'end'
		},
		...(people.some(row=>row.review_count>0)?[{field:'review_count' as const,label:ctx.t('reports.commission.review_lines'),cell:reviewBadge}]:[]),
 { field: 'state_label', label: ctx.t('reports.commission.statement_status'), cell: badge },
		{ field: 'latest_number', label: ctx.t('component.monthly_commission_statement') }
	]}
	<Table
		{ctx}
		layout="grid"
		of={people}
		key="monthly_commission"
		columns={peopleColumns}
		selection_matrix_aggregation={{
			outstanding: sum_money(ctx.t('reports.commission.outstanding')),
			paid_amount: sum_money(ctx.t('reports.commission.paid_amount'))
		}}
		on_open={(row) => {
			if (row.latest_statement) open_record('commission_statements', row.latest_statement);
		}}
		{...ctx.catalog?.commission_statements?.create ? { row_trailing: approveAction } : {}}
		toolbar={{
			title: false,
			description: false,
			new: false,
			export: true,

			actions:
				people.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('reports.export_all'),
								run: () => downloadXlsx('commission', day.today, peopleColumns, people)
							}
						]
					: []
		}}
	>
		{#snippet empty()}<EmptyState title={emptyMessage} />{/snippet}
	</Table>
{/snippet}
{#snippet linesTab()}
	{@const lineColumns: readonly Col<(typeof lines)[number]>[] = [
		{ field: 'owner_name', label: label(ctx, 'orders', 'owner_name') },
		{ field: 'currency', label: label(ctx, 'orders', 'currency') },
		{ field: 'number', label: ctx.t('models.orders.singular') },
		{
			field:'ordered_on',label:label(ctx,'orders','ordered_on'),kind:{kind:'date'}
  },
  {field:'invoice',label:ctx.t('reports.commission.invoice_line')},
  {
  field: 'settled_on',
  label: ctx.t('reports.commission.last_cash'),
			kind: { kind: 'date', optional: true }
		},
		{ field: 'product', label: ctx.t('reports.sales.product') },
		{
			field: 'basis_quantity',
			label: ctx.t('reports.commission.basis_quantity'),
			kind: { kind: 'decimal', scale: 3, optional: true },
			align: 'end'
		},
		{ field: 'basis_unit_display', label: ctx.t('reports.sales.unit') },
		{
			field: 'spread',
			label: ctx.t('reports.commission.spread'),
			kind: { kind: 'decimal', scale: 4, optional: true },
			align: 'end'
		},
		{ field: 'amount', label: label(ctx, 'orders', 'amount'), kind: moneyKind, align: 'end' },
		...(lines.some(row=>row.review_label!==null)?[{field:'review_label' as const,label:ctx.t('reports.commission.review_reason'),cell:reviewBadge}]:[]),
 { field: 'reason_label', label: ctx.t('reports.commission.calculation_status'), cell: badge }
	]}
	<Table
		{ctx}
		layout="grid"
		of={lines}
		key="commission_lines"
		columns={lineColumns}
		selection_matrix_aggregation={{
			amount: sum_money(label(ctx, 'orders', 'amount'))
		}}
		on_open={(row) => open_record('orders', row.order)}
		toolbar={{
			title: false,
			description: false,
			new: false,
			export: true,

			actions:
				lines.length > 0
					? [
							{
								icon: 'lucide:file-spreadsheet',
								name: ctx.t('reports.export_all'),
								run: () => downloadXlsx('commission-lines', day.today, lineColumns, lines)
							}
						]
					: []
		}}
	>
		{#snippet empty()}<EmptyState title={emptyMessage} />{/snippet}
	</Table>
{/snippet}

{#snippet estimatesTab()}
	{#if view === 'orders' || view === 'drafts'}<CommissionEstimates
			{ctx}
			{period}
			drafts={view === 'drafts'}
		/>{/if}
{/snippet}
<Stack size="fill" gap="sm">
	<ReportScope label={ctx.t('reports.scope.filters')}>{@render scope?.()}</ReportScope><Bound
		size="fill"
		min_height="18rem"
	>
		{#if failed !== null || first.error}
			<Stack size="fill" gap="sm">
				<EmptyState tone="danger" title={failed ?? first.error?.message ?? ''} />
			</Stack>
		{:else if !board}
			<div aria-busy="true" aria-label={ctx.t('component.reports_loading')}><TableSkeleton /></div>
		{:else}
			<Tabs
				level={2}
				value={view}
				on_value_change={(next) =>
					(view =
						next === 'lines' || next === 'orders' || next === 'drafts' ? next : 'salespeople')}
				tabs={[
					{
						name: 'salespeople',
						title: ctx.t('reports.commission.payouts'),
						body: salespeopleTab
					},
					{ name: 'lines', title: ctx.t('reports.commission.cash_lines'), body: linesTab },
					{ name: 'orders', title: ctx.t('reports.commission.estimates'), body: estimatesTab },
					{ name: 'drafts', title: ctx.t('reports.commission.drafts'), body: estimatesTab }
				]}
			/>
		{/if}
		{#if selection && board?.some((row) => row.calculation_hash === selection?.calculation_hash && ['unacknowledged', 'changed'].includes(row.state))}
			<Dialog.Root
				open
				on_open_change={(open) => {
					if (!open) selection = null;
				}}
			>
				<Dialog.Content>
					<Dialog.Title>{ctx.t('component.monthly_commission_statement')}</Dialog.Title>
					<p>
						{selection.owner_name} · {selection.period.slice(0, 7)} · <Show
							{ctx}
							kind={{ kind: 'money', currency: 'currency' }}
							value={selection.amount}
							row={selection}
						/>
					</p>
					{#if selection.review_count}
						<div role="alert" class="space-y-2">
							<Badge variant="warning">
								{ctx.t('reports.commission.review_lines')} · {selection.review_count}
							</Badge>
							<p>{ctx.t('reports.commission.review_guidance')}</p>
							<ul class="max-h-48 space-y-2 overflow-y-auto text-sm">
								{#each selection.lines as line}
									{#if line.review}
										<li>
											<span class="font-medium">{ctx.t(`reports.commission.${line.review}`)}</span>
											· {line.number}
											· {line.invoice} · {line.product}
										</li>
									{/if}
								{/each}
							</ul>
						</div>
					{:else}<p>{ctx.t('reports.commission.approval_review')}</p>{/if}
					<Form
						{ctx}
						of="commission_statements"
						mode="create"
						values={{
							owner: selection.owner,
							period: selection.period,
							currency: selection.currency,
							calculation_hash: selection.calculation_hash
						}}
						fields={[]}
						submit={selection.review_count
							? ctx.t('reports.commission.review_approve')
							: ctx.t('component.commission_acknowledge')}
						on_outcome={() => (selection = null)}
					/>
				</Dialog.Content>
			</Dialog.Root>
		{/if}
	</Bound>
</Stack>
