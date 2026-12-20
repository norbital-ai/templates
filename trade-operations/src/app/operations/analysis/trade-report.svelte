<script lang="ts">
	// What was sold, or what was bought, in a period: one report, seen from either side. It counts what was ordered, what
	// was delivered or what was invoiced, by party, model, person or over time, and any row opens the lines behind it. The
	// database adds it up, so a year answers as fast as a day.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Chart,
		Combobox,
		InputGroup,
		SegmentedControl,
		Table,
		Tabs,
		TimeInput,
		format,
		label,
		type Col,
		type Kind
	} from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Bound, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import { stockReadFor } from '../../../lib/cover.js';
	import { stepRange, steps } from '../../../lib/order-period.js';
	import { addDays } from '../../../lib/quantities.js';
	import { listingColumns, readListing } from '../../../lib/reports/listing.js';
	import {
		TradeView,
		linesWhere,
		linesWithoutCost,
		ordersWhere,
		shownGroups,
		tradeGroups,
		tradeTotals,
		tradeViews,
		unpaidOfOrders,
		type ShownGroup,
		type TradeBy,
		type TradeDirection,
		type TradeScope
	} from '../../../lib/reports/trade.js';
	import { stockAvailability } from '../../../lib/stock-availability.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';
	import { displayUnit, qtyToDisplay } from '../../../lib/unit-display.js';
	import { downloadXlsx } from '../../../lib/xlsx.js';
	import ReportScope from './report-scope.svelte';
	import { basesFor, type TradePeriod } from './trade-period.js';

	let {
		ctx,
		direction,
		period,
		on_change
	}: {
		ctx: PageContext;
		direction: TradeDirection;
		/** What is counted, how long the period is, and a day inside it: today's until one is picked. */
		period: TradePeriod;
		on_change: (next: TradePeriod) => void;
	} = $props();
	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	const sales = $derived(direction === 'sales');
	const bases = $derived(basesFor(ctx, direction));
	const basis = $derived(bases.find((name) => name === period.basis) ?? bases[0] ?? 'order');
	const held = $derived(stepRange(period.step, period.on ?? day.today));

	// ── what is asked ──
	let relation = $state<'all' | 'related' | 'third'>('all');
	const related = $derived(
		relation === 'all'
			? null
			: ctx.query({
					parties: { where: { related_party: { eq: true } }, fields: ['name'], limit: 1000 }
				})
	);
	const parties = $derived(
		related === null
			? null
			: {
					only: relation === 'related',
					ids: related.current?.parties.rows.map(({ id }) => id) ?? []
				}
	);
	const scope = $derived<TradeScope | null>(
		related !== null && related.current === undefined
			? null
			: { direction, basis, from: held.from, to: addDays(held.until, -1), parties }
	);
	// how it is counted stays with the viewer; a single day has no course over time
	const chosen = new PersistedState<typeof TradeView.Type>('trade:report-view', 'party', {
		schema: TradeView
	});
	const views = $derived(tradeViews.filter((name) => name !== 'date' || period.step !== 'day'));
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
	const days = $derived(scope && tradeGroups(scope, 'date').live(ctx, scope));
	const groups = $derived(
		scope && view !== 'lines' && view !== 'date' ? tradeGroups(scope, view).live(ctx, scope) : days
	);
	const billed = $derived(
		scope?.basis === 'order' && ctx.catalog?.account_entries
			? unpaidOfOrders.live(ctx, scope)
			: null
	);
	const unpaid = (currency: string) => {
		const left = billed?.current?.get(currency);
		return left ? amount(left.amount, left.currency) : '—';
	};
	const uncosted = $derived(
		sales && scope && scope.basis !== 'order' ? linesWithoutCost.live(ctx, scope) : null
	);
	const failure = $derived((days?.error ?? groups?.error ?? related?.error)?.message ?? null);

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
		days?.current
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
			ctx.policies.some((policy) => policy === 'finance' || policy === 'crc')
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
		].join(' ')
	);

	// ── the rows ──
	const rows = $derived(
		groups?.current && view !== 'lines'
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
				? stockAvailability(stockRead.current, {
						today: day.today,
						now: Date.parse(clock.now)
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
					: ctx.t(period.step === 'year' ? 'reports.trade.view.month' : 'reports.trade.view.day');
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
	const dated = (on: string) =>
		period.step === 'year'
			? new Intl.DateTimeFormat(ctx.locale, {
					year: 'numeric',
					month: 'short',
					timeZone: 'UTC'
				}).format(new Date(`${on}T00:00:00Z`))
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
			? stepRange(period.step === 'year' ? 'month' : 'day', PlainDate.unsafe(named.key))
			: null
	);
	const drilled = $derived(
		scope && (dates ? { ...scope, from: dates.from, to: addDays(dates.until, -1) } : scope)
	);
	const ofOrders = $derived(
		drilled && {
			...ordersWhere(drilled),
			...(named?.party ? { party: { eq: named.party } } : {}),
			...(named?.product ? { lines: { some: { product: { eq: named.product } } } } : {}),
			...(named?.by === 'staff' ? { owner_name: { eq: named.key } } : {})
		}
	);
	const ofLines = $derived(
		drilled && {
			...linesWhere(drilled),
			...(named?.party ? { party: { eq: named.party } } : {}),
			...(named?.product ? { product: { eq: named.product } } : {}),
			...(named?.by === 'staff' ? { order: { is: { owner_name: { eq: named.key } } } } : {})
		}
	);

	// ── the whole listing, as a file ──
	const periodName = $derived(
		held.from.slice(0, period.step === 'year' ? 4 : period.step === 'month' ? 7 : 10)
	);
	const toolbar = $derived({
		title: picked?.name ?? false,
		description: about,
		new: false,
		export: true,
		actions:
			scope?.basis === 'order'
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
			chosen.current = 'lines';
		}}
		{toolbar}
		{empty}
	/>
{/snippet}
{#snippet groupTab()}
	{#if view === 'date'}
		<Stack size="fill" gap="sm">
			<Bound height="18rem">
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
			<Bound size="fill" min_height="12rem">{@render counted('date')}</Bound>
		</Stack>
	{:else if view !== 'lines'}{@render counted(view)}{/if}
{/snippet}
{#snippet linesTab()}
	{#if basis === 'order' && ofOrders}
		<Table
			{ctx}
			of="orders"
			key="trade_orders"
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
			{toolbar}
		/>
	{:else if ofLines}
		<Table
			{ctx}
			of="trade_lines"
			key="trade_lines"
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
			{toolbar}
		/>
	{/if}
{/snippet}

<Stack size="fill" min_height="18rem" gap="sm">
	<ReportScope label={ctx.t('reports.scope.filters')}>
		<SegmentedControl
			label={ctx.t('reports.trade.counted')}
			value={basis}
			options={bases.map((value) => ({
				value,
				label: ctx.t(
					`reports.trade.counted.${value === 'delivery' ? (`${direction}_delivery` as const) : value}`
				)
			}))}
			on_change={(next) => {
				const basis = bases.find((name) => name === next);
				if (basis) move({ ...period, basis });
			}}
		/>
		<!-- how long, then which one: the picker is the step's own (a day, a week, a month or a year) -->
		<InputGroup aria-label={ctx.t('reports.period')}>
			<Combobox
				id={`${direction}-step`}
				value={period.step}
				options={steps.map((name) => ({ value: name, label: ctx.t(`component.period_${name}`) }))}
				on_change={(next) => {
					const step = steps.find((name) => name === next);
					if (step) move({ ...period, step });
				}}
			/>
			<!-- a picker made anew for its step: nothing typed for a month lingers in a year -->
			{#key period.step}
				<TimeInput
					{ctx}
					id={`${direction}-on`}
					of="date"
					precision={period.step}
					value={held.from}
					on_change={(next: string | null) =>
						move({ ...period, on: next === null ? null : (PlainDate.parse(next) ?? null) })}
				/>
			{/key}
		</InputGroup>
		<InputGroup label={ctx.t('reports.party.filter')} for={`${direction}-relation`}>
			<Combobox
				id={`${direction}-relation`}
				value={relation}
				options={[
					{ value: 'all', label: ctx.t('reports.party.all') },
					{ value: 'related', label: ctx.t('reports.party.related') },
					{ value: 'third', label: ctx.t('reports.party.third_party') }
				]}
				on_change={(next) => {
					if (next === 'all' || next === 'related' || next === 'third') relation = next;
				}}
			/>
		</InputGroup>
		{#if picked}
			<Button variant="outline" onclick={() => (picked = null)}>
				{ctx.t('reports.trade.show_all')}
			</Button>
		{/if}
	</ReportScope>
	<ReportTotals rows={failure === null ? totals : null} labels={strip} />
	<Bound size="fill" min_height="18rem">
		<Tabs
			level={2}
			value={view}
			on_value_change={(next) => {
				const name = views.find((one) => one === next);
				if (!name) return;
				chosen.current = name;
				picked = null;
			}}
			tabs={views.map((name) => ({
				name,
				title:
					name === 'lines'
						? ctx.t(
								basis === 'order' ? 'reports.trade.documents.order' : 'reports.trade.view.lines'
							)
						: nameOf(name),
				body: name === 'lines' ? linesTab : groupTab
			}))}
		/>
	</Bound>
</Stack>
