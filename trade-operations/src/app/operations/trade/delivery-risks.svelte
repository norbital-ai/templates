<script lang="ts">
	// What might fail: every delivery without its goods, everything overdue, and what cannot be counted as it stands.
	import type { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, Combobox, Table, open_record, type Col } from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Stack } from '@norbital-ai/ui/layout';
	import { answerText, flagText } from '../../../lib/cover.js';
	import { riskKinds, type Reason, type Risk, type RiskKind } from '../../../lib/delivery-risks.js';
	import { OrderPeriod, periodRange } from '../../../lib/order-period.js';
	import type { ProductStock } from '../../../lib/stock-availability.js';
	import ListState from '../../../lib/ui/list-state.svelte';
	import Quantity from '../../../lib/ui/quantity.svelte';
	import { displayUnit, qtyToDisplay } from '../../../lib/unit-display.js';
	import OrderPeriodBar from './order-period.svelte';

	let {
		ctx,
		risks,
		failure,
		can_open,
		on_product
	}: {
		ctx: PageContext;
		/** `null` while they are read. */
		risks: readonly Risk<ProductStock>[] | null;
		failure: string | null;
		/** Whether the reader may open that row's order. */
		can_open: (risk: Risk<ProductStock>) => boolean;
		on_product: (product: string) => void;
	} = $props();

	const day = ctx.clock('day');
	// a notice opens the kind it is about
	const linked =
		typeof location === 'undefined' ? null : new URL(location.href).searchParams.get('risk');
	let kind = $state<RiskKind | null>(riskKinds.find((name) => name === linked) ?? null);
	const period = new PersistedState<OrderPeriod>(
		'trade:risk-period',
		{ span: 'all', on: null },
		{ schema: OrderPeriod }
	);
	const range = $derived(periodRange(period.current, day.today));
	// what names no date is at risk on every one
	const inRange = (date: PlainDate | null) =>
		range === null || date === null || (date >= range.from && date < range.until);

	const reasonText = (reason: Reason, unit: string | null) =>
		reason.kind === 'shortage'
			? answerText(ctx, reason.answer, unit)
			: reason.kind === 'details'
				? flagText(ctx, reason.missing)
				: ctx.t(`plan.risk.${reason.kind}`);
	const rows = $derived(
		risks
			?.filter(
				({ line, reasons }) =>
					inRange(line?.date ?? null) &&
					(kind === null || reasons.some((reason) => reason.kind === kind))
			)
			.map((risk) => {
				const { line, product, reasons } = risk;
				const said = reasons.map((reason) => ({
					text: reasonText(reason, product?.parts.unit ?? null),
					tone: reason.kind === 'details' ? ('warning' as const) : ('destructive' as const)
				}));
				return {
					$id: risk.$id,
					name: risk.name,
					risk: said.map(({ text }) => text).join(' · '),
					said,
					product: risk.productName,
					date: line?.date ?? null,
					quantity: line && (qtyToDisplay(line.openQty, line.unit) ?? line.openQty),
					unit: line ? displayUnit(line.unit, ctx.locale) || line.unit : '',
					owner: line?.ownerName ?? null
				};
			}) ?? null
	);
	type RiskRow = NonNullable<typeof rows>[number];
	const words = { kind: 'text', optional: true } as const;
	// a phone card shows its row's first three fields after the name, so what decides comes first
	const columns = $derived<readonly Col<RiskRow>[]>([
		{ field: 'name', label: ctx.t('cover.column.order'), kind: words },
		{
			field: 'risk',
			card_label: ctx.t('plan.risk'),
			label: ctx.t('plan.risk'),
			kind: words,
			cell: riskCell
		},
		{ field: 'product', label: ctx.t('cover.column.product'), kind: words },
		{ field: 'date', label: ctx.t('cover.column.date'), kind: { kind: 'date', optional: true } },
		{
			field: 'quantity',
			label: ctx.t('cover.column.quantity'),
			kind: { kind: 'decimal', scale: 3, optional: true },
			align: 'end',
			cell: quantityCell
		},
		{ field: 'owner', hide: 'narrow', label: ctx.t('models.orders.fields.owner'), kind: words }
	]);
</script>

{#snippet riskCell({ row }: { row: RiskRow })}
	<span class="flex min-w-0 flex-wrap gap-x-2">
		{#each row.said as { text, tone } (text)}<Badge inline variant={tone}>{text}</Badge>{/each}
	</span>
{/snippet}
{#snippet quantityCell({ row, value }: { row: RiskRow; value: string | null | undefined })}
	<Quantity {ctx} {value} unit={row.unit} />
{/snippet}
{#snippet kinds()}
	<div class="w-48">
		<Combobox
			searchable={false}
			clearable
			placeholder={ctx.t('plan.risk.all')}
			aria-label={ctx.t('plan.risk')}
			options={riskKinds.map((value) => ({ value, label: ctx.t(`plan.risk.${value}`) }))}
			value={kind}
			on_change={(next) => (kind = next)}
		/>
	</div>
{/snippet}
{#snippet dates()}
	<OrderPeriodBar
		{ctx}
		label={ctx.t('cover.column.date')}
		period={period.current}
		on_change={(next) => (period.current = next)}
	/>
{/snippet}
<Stack size="fill" min_height="18rem" gap="sm">
	<p class="text-meta">{ctx.t('plan.risks.how')}</p>
	<Table
		{ctx}
		of={rows ?? []}
		key="delivery_risks"
		{columns}
		toolbar={{ title: false, new: false, export: true, controls: kinds, trailing: dates }}
		on_open={({ $id }) => {
			const risk = risks?.find((one) => one.$id === $id);
			if (risk && risk.orderId !== null && can_open(risk)) open_record('orders', risk.orderId);
			else if (risk?.product) on_product(risk.product.$id);
		}}
	>
		{#snippet empty()}
			<ListState
				{ctx}
				{failure}
				loading={!rows}
				title={ctx.t(risks?.length ? 'plan.risks.no_match' : 'plan.risks.empty')}
			/>
		{/snippet}
	</Table>
</Stack>
