<script lang="ts">
	// What was sold, or what was bought, in a period: one report, seen from either side. It counts what was ordered, what
	// was delivered or what was invoiced, by party, model, person or over time, and any row opens the lines behind it. The
	// database adds it up, so a year answers as fast as a day.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Chart,
		Combobox,
		Sheet,
		Table,
		format,
		label,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Bound, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import { stockReadFor } from '../../lib/cover.js';
	import { periodRange, stepRange } from '../../service/period/+service.js';
	import { listingColumns, readListing } from '../../lib/reports/listing.js';
	import {
		byMonth,
		linesWhere,
		ordersWhere,
		shownGroups,
		tradeTotals,
		tradeViews,
		type ShownGroup,
		type TradeBy,
		type TradeDirection,
		type TradeScope
	} from '../../service/trade_reports/+service.js';
	import {
		TradeView,
		linesWithoutCost,
		tradeGroups,
		unpaidOfOrders
	} from '../../service/trade_reports/io.js';
	import { stockProjection } from '../../service/stock_availability/+service.js';
	import ListState from '../../lib/ui/list-state.svelte';
	import PeriodPicker from '../../lib/ui/period-picker.svelte';
	import Quantity from '../../lib/ui/quantity.svelte';
	import ReportScope from '../../lib/ui/report-scope.svelte';
	import ReportTotals from '../../lib/ui/report-totals.svelte';
	import { displayUnit, qtyToDisplay } from '../../service/quantities/+service.js';
	import { downloadXlsx } from '../../lib/xlsx.js';
	import { basesFor, type TradePeriod } from '../../lib/reports/trade-period.js';

	let {
		ctx,
		direction,
		period,
		on_change
	}: {
		ctx: PageContext;
		direction: TradeDirection;
		/** What is counted, and its days: every one, or a step's, today's until another is picked. */
		period: TradePeriod;
		on_change: (next: TradePeriod) => void;
	} = $props();
	const day = ctx.clock('day');
	const sales = $derived(direction === 'sales');
	const bases = $derived(basesFor(ctx, direction));
	const basis = $derived(bases.find((name) => name === period.basis) ?? bases[0] ?? 'order');
	const held = $derived(periodRange(period, day.today));

	// ── what is asked ──
	const scope = $derived<TradeScope>({
		direction,
		basis,
		...(held === null
			? { from: null, to: null }
			: { from: held.from, to: PlainDate.addDays(held.until, -1) }),
		parties: null
	});
	// how it is counted stays with the viewer; a single day has no course over time
	const chosen = new PersistedState<typeof TradeView.Type>('trade:report-view', 'party', {
		schema: TradeView
	});
	const views = $derived(
		tradeViews.filter(
			(name) =>
				(name !== 'date' || period.step !== 'day') && (name !== 'lines' || basis !== 'order')
		)
	);
	const view = $derived(views.find((name) => name === chosen.current) ?? 'party');
	/** One party, model, person or date picked to see its lines. */
	let picked = $state<
		(Pick<ShownGroup, 'key' | 'party' | 'product'> & { by: TradeBy; name: string }) | null
	>(null);
	/** Another period or count: a date picked in the last one is not in it. */
	const move = (next: TradePeriod) => {
		if (picked?.by === 'date') picked = null;
		on_change(next);
	};
	const days = $derived(tradeGroups(ctx, scope, 'date'));
	const groups = $derived(
		view !== 'lines' && view !== 'date' ? tradeGroups(ctx, scope, view) : days
	);
	const billed = $derived(
		scope.basis === 'order' && ctx.catalog?.account_entries ? unpaidOfOrders(ctx, scope) : null
	);
	const unpaid = (currency: string) => {
		const left = billed?.current?.get(currency);
		return left ? amount(left.amount, left.currency) : '—';
	};
	const uncosted = $derived(sales && scope.basis !== 'order' ? linesWithoutCost(ctx, scope) : null);
	// asked with the figures, not once they have come: every read is named here, before the first row shows
	const failure = $derived(
		(days.error ?? groups.error ?? billed?.error ?? uncosted?.error)?.message ?? null
	);

	// ── the figures above ──
	const amount = (value: string | null | undefined, currency: string) =>
		value == null
			? '—'
			: format({ kind: 'money', currency }, value, { locale: ctx.locale, currency });
	const hasMargin = $derived(sales && basis !== 'order');
	const strip = $derived([
		...(basis === 'order' ? [ctx.t('reports.trade.documents.order')] : []),
		label(ctx, 'orders', 'quantity'),
		ctx.t('reports.trade.net'),
		...(basis === 'order' ? [ctx.t('reports.trade.unpaid')] : []),
		...(hasMargin ? [ctx.t('reports.trade.margin')] : [])
	]);
	const totals = $derived(
		days.current
			? tradeTotals(days.current, ctx.locale).map((row) => {
					const values = [
						...(basis === 'order' ? [String(row.orders ?? '—')] : []),
						row.quantity
							.map(
								({ quantity, unit }) =>
									`${format({ kind: 'decimal', scale: 3 }, quantity ?? '0', { locale: ctx.locale })} ${unit}`
							)
							.join(' · ') || '—',
						amount(row.net, row.currency),
						...(basis === 'order' ? [unpaid(row.currency)] : []),
						...(hasMargin
							? [
									row.margin === null || row.cost_currency === null
										? '—'
										: `${amount(row.margin, row.cost_currency)} · ${row.margin_rate}%`
								]
							: [])
					];
					return {
						key: row.currency,
						figures: strip.map((name, index) => ({ label: name, value: values[index] ?? '—' }))
					};
				})
			: null
	);

	// ── what a reader is told of it ──
	const whole = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) ||
			ctx.policies.some((policy) => policy === 'finance' || policy === 'all_orders')
	);
	const about = $derived(
		[
			ctx.t(`reports.trade.about.${direction}_${basis}`),
			...(sales && !whole ? [ctx.t('reports.trade.scope.team')] : []),
			...(basis === 'order' ? [ctx.t('reports.trade.about.unpaid')] : []),
			...(hasMargin
				? [
						ctx.t('reports.trade.about.margin'),
						...(uncosted?.current
							? [ctx.t('reports.trade.uncosted', { count: uncosted.current })]
							: [])
					]
				: [])
		].join('\n\n')
	);

	// ── the rows ──
	const rows = $derived(
		groups.current && view !== 'lines'
			? shownGroups(groups.current, view, period.step, ctx.locale)
			: null
	);
	// how fast a model sells against how much is left decides its price
	const stockRead = $derived(
		sales && view === 'model' && ctx.catalog?.stock_snapshots ? stockReadFor(ctx) : null
	);
	const available = $derived(
		new Map<string, { readonly unit: string; readonly quantity: string | null }>(
			stockRead?.current
				? stockProjection(stockRead.current.answer, {
						today: day.today,
						others: stockRead.current.others.rows
					}).products.map((product) => [
						product.$id,
						{
							unit: displayUnit(product.unit, ctx.locale) || (product.unit ?? ''),
							quantity: qtyToDisplay(product.available, product.unit)
						}
					])
				: []
		)
	);
	const shown = $derived(
		rows?.map((row) => {
			const stock = view === 'model' ? available.get(row.key) : undefined;
			return {
				...row,
				name: row.name || ctx.t('reports.trade.unnamed'),
				// told only in the unit the row is counted in
				available: stock?.unit === row.unit ? stock.quantity : null
			};
		}) ?? null
	);
	type Shown = NonNullable<typeof shown>[number];
	const money: Kind = { kind: 'money', currency: 'currency', optional: true };
	const costKind: Kind = { kind: 'money', currency: 'cost_currency', optional: true };
	const rate: Kind = { kind: 'decimal', scale: 1, optional: true };
	const goods: Kind = { kind: 'decimal', scale: 3, optional: true };
	const nameOf = (by: TradeBy) =>
		by === 'model'
			? ctx.t('reports.trade.view.model')
			: by === 'party'
				? ctx.t(`reports.trade.party.${direction}`)
				: by === 'staff'
					? ctx.t(`reports.trade.staff.${direction}`)
					: ctx.t(byMonth(period.step) ? 'reports.trade.view.month' : 'reports.trade.view.day');
	const columnsOf = (by: TradeBy): readonly Col<Shown>[] => [
		{
			field: 'name',
			label: nameOf(by),
			...(by === 'date' ? { cell: dateCell } : {}),
			kind: { kind: 'text', optional: true }
		},
		...(basis === 'order' && by !== 'model'
			? [
					{
						field: 'orders' as const,
						card_label: ctx.t('reports.trade.documents.order'),
						label: ctx.t('reports.trade.documents.order'),
						kind: { kind: 'int', optional: true } as const,
						align: 'end' as const
					}
				]
			: []),
		{
			field: 'quantity',
			card_label: label(ctx, 'orders', 'quantity'),
			label: label(ctx, 'orders', 'quantity'),
			kind: goods,
			align: 'end',
			cell: quantityCell
		},
		{ field: 'net', label: ctx.t('reports.trade.net'), kind: money, align: 'end' },
		{ field: 'share', label: ctx.t('reports.trade.share'), kind: rate, align: 'end' },
		...(hasMargin
			? [
					{
						field: 'margin' as const,
						label: ctx.t('reports.trade.margin'),
						kind: costKind,
						align: 'end' as const
					},
					{
						field: 'margin_rate' as const,
						label: ctx.t('reports.trade.margin_rate'),
						kind: rate,
						align: 'end' as const
					}
				]
			: []),
		...(by === 'model' && sales && ctx.catalog?.stock_snapshots
			? [
					{
						field: 'available' as const,
						card_label: ctx.t('stock.availability.available'),
						label: ctx.t('stock.availability.available'),
						description: ctx.t('stock.availability.basis'),
						kind: goods,
						align: 'end' as const,
						cell: quantityCell
					}
				]
			: [])
	];
	const monthOf = $derived(
		new Intl.DateTimeFormat(ctx.locale, { year: 'numeric', month: 'short', timeZone: 'UTC' })
	);
	const dated = (on: string) =>
		byMonth(period.step)
			? monthOf.format(new Date(`${on}T00:00:00Z`))
			: format({ kind: 'date' }, on, { locale: ctx.locale });
	const main = $derived(rows?.[0]?.currency ?? null);
	const course = $derived(
		(rows ?? [])
			.filter(({ currency }) => currency === main)
			.map(({ name, net }) => ({ on: dated(name), net: net === null ? null : Number(net) }))
	);

	// ── the lines behind a row, or all of them: a page at a time ──
	const named = $derived(picked !== null && picked.key !== '' ? picked : null);
	const dates = $derived(
		named?.by === 'date'
			? stepRange(byMonth(period.step) ? 'month' : 'day', PlainDate.unsafe(named.key))
			: null
	);
	const drilled = $derived(
		dates ? { ...scope, from: dates.from, to: PlainDate.addDays(dates.until, -1) } : scope
	);
	const ofOrders = $derived({
		...ordersWhere(drilled),
		...(named?.party ? { party: { eq: named.party } } : {}),
		...(named?.product ? { lines: { some: { product: { eq: named.product } } } } : {}),
		...(named?.by === 'staff' ? { owner_name: { eq: named.key } } : {})
	});
	const ofLines = $derived({
		...linesWhere(drilled),
		...(named?.party ? { party: { eq: named.party } } : {}),
		...(named?.product ? { product: { eq: named.product } } : {}),
		...(named?.by === 'staff' ? { order: { is: { owner_name: { eq: named.key } } } } : {})
	});

	// ── the whole listing, as a file ──
	const periodName = $derived(
		held === null
			? 'all'
			: held.from.slice(0, period.step === 'year' ? 4 : period.step === 'month' ? 7 : 10)
	);
	const toolbar = $derived({
		title: ctx.t(sales ? 'reports.trade.sales' : 'reports.trade.purchases'),
		trailing: scopeBar,
		description: about,
		new: false,
		export: true,
		actions:
			scope.basis === 'order'
				? [
						{
							icon: 'lucide:file-spreadsheet',
							name: ctx.t(`reports.trade.listing.${direction}`),
							run: () =>
								Effect.map(readListing(ctx, scope), (lines) =>
									downloadXlsx(
										`${sales ? 'sales' : 'purchase'}-orders`,
										periodName,
										listingColumns(ctx, direction),
										lines
									)
								)
						}
					]
				: []
	} as const);
</script>

{#snippet scopeBar()}
	<ReportScope
		label={ctx.t('reports.scope.filters')}
		items={[
			{
				key: 'basis',
				label: ctx.t('reports.trade.counted'),
				active: basis !== bases[0],
				snippet: basisControl
			},
			{
				key: 'view',
				label: ctx.t('reports.trade.view'),
				active: view !== views[0],
				snippet: viewControl
			},
			{
				key: 'period',
				label: ctx.t('component.period'),
				active: period.step !== 'month' || period.on !== null,
				snippet: periodControl
			}
		]}
	/>
{/snippet}
{#snippet reportSummary()}
	<ReportTotals rows={failure === null ? totals : null} labels={strip} />
{/snippet}
{#snippet dateSummary()}
	<Stack gap="sm">
		<ReportTotals rows={failure === null ? totals : null} labels={strip} />
		<Bound height="16rem">
			<Chart
				{ctx}
				of={course}
				x="on"
				y="net"
				kind="bar"
				series_styles={{ net: { label: ctx.t('reports.trade.net') } }}
				title={`${ctx.t('reports.trade.net')} · ${main ?? ''}`}
			/>
		</Bound>
	</Stack>
{/snippet}

{#snippet quantityCell({ row, value }: { row: Shown; value: string | null | undefined })}
	<Quantity {ctx} {value} unit={row.unit} />
{/snippet}
{#snippet dateCell({ row }: { row: Shown })}{dated(row.key)}{/snippet}
{#snippet empty()}
	<ListState {ctx} {failure} loading={!shown} title={ctx.t(`reports.trade.empty.${direction}`)} />
{/snippet}
{#snippet counted(by: TradeBy)}
	<Table
		{ctx}
		of={shown ?? []}
		key={`trade_by_${by}`}
		columns={columnsOf(by)}
		on_open={(row) => {
			const { key, party, product } = row;
			picked = { by, key, party, product, name: by === 'date' ? dated(key) : row.name };
		}}
		{toolbar}
		summary={by === 'date' ? dateSummary : reportSummary}
		{empty}
	/>
{/snippet}
{#snippet groupTab()}
	{#if view !== 'lines'}{@render counted(view)}{/if}
{/snippet}
{#snippet linesTab()}
	<Table
		{ctx}
		of="trade_lines"
		key="trade_lines"
		hidden_where={linesWhere(scope)}
		order_by={[{ dated_on: 'desc' }, { reference: 'desc' }]}
		page_size={50}
		columns={[
			'reference',
			'dated_on',
			'order',
			'party',
			'product',
			'lot_number',
			'quantity',
			'unit',
			'net',
			'tax',
			...(hasMargin ? (['cost', 'margin'] as const) : [])
		]}
		{toolbar}
		summary={reportSummary}
	/>
{/snippet}

{#snippet basisControl()}
	<Combobox
		id={`${direction}-basis`}
		aria-label={ctx.t('reports.trade.counted')}
		class="w-auto"
		searchable={false}
		value={basis}
		options={bases.map((value) => ({
			value,
			label: ctx.t(
				`reports.trade.counted.${value === 'delivery' ? (`${direction}_delivery` as const) : value}`
			)
		}))}
		on_change={(next) => {
			const found = bases.find((name) => name === next);
			if (found) move({ ...period, basis: found });
		}}
	/>
{/snippet}
{#snippet viewControl()}
	<Combobox
		id={`${direction}-view`}
		aria-label={ctx.t('reports.trade.view')}
		class="w-auto"
		searchable={false}
		value={view}
		options={views.map((name) => ({
			value: name,
			label: name === 'lines' ? ctx.t('reports.trade.view.lines') : nameOf(name)
		}))}
		on_change={(next) => {
			const name = views.find((one) => one === next);
			if (!name) return;
			chosen.current = name;
			picked = null;
		}}
	/>
{/snippet}
{#snippet periodControl()}
	<PeriodPicker
		{ctx}
		id={direction}
		label={ctx.t(
			`reports.trade.dated.${basis === 'delivery' ? (`${direction}_delivery` as const) : basis}`
		)}
		{period}
		paginate={false}
		on_change={({ step, on }) => move({ ...period, step, on })}
	/>
{/snippet}

<Bound size="fill" min_height="18rem">
	{#if view === 'lines'}
		{@render linesTab()}
	{:else}
		{@render groupTab()}
	{/if}
</Bound>
<Sheet
	open={picked !== null}
	on_open_change={(next) => {
		if (!next) picked = null;
	}}
	title={picked?.name ?? ''}
	memory={`trade-report-${direction}`}
>
	<Bound size="fill" min_height="18rem">
		{#if picked}
			{#if basis === 'order'}
				<Table
					{ctx}
					of="orders"
					key={`trade_orders_${direction}_drill`}
					hidden_where={ofOrders}
					order_by={[{ ordered_on: 'desc' }, { number: 'desc' }]}
					page_size={50}
					columns={[
						'number',
						'ordered_on',
						'party',
						'owner_name',
						'line_count',
						'net',
						'total',
						'estimated_delivery_date'
					]}
					toolbar={{ title: false, new: false, export: true }}
				/>
			{:else}
				<Table
					{ctx}
					of="trade_lines"
					key={`trade_lines_${direction}_drill`}
					hidden_where={ofLines}
					order_by={[{ dated_on: 'desc' }, { reference: 'desc' }]}
					page_size={50}
					columns={[
						'reference',
						'dated_on',
						'order',
						'party',
						'product',
						'lot_number',
						'quantity',
						'unit',
						'net',
						'tax',
						...(hasMargin ? (['cost', 'margin'] as const) : [])
					]}
					toolbar={{ title: false, new: false, export: true }}
				/>
			{/if}
		{/if}
	</Bound>
</Sheet>
