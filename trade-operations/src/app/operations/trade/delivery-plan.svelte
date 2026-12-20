<script lang="ts">
	// The projection as a plan: every product on one axis of days, past and ahead, and the list of what might fail.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Tabs } from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { Schema } from 'effect';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import { pastLinesFor, stockReadFor } from '../../../lib/cover.js';
	import { risksOf, type Risk } from '../../../lib/delivery-risks.js';
	import { stockAvailability, type ProductStock } from '../../../lib/stock-availability.js';
	import StockForecastDrawer from '../warehouse/stock-forecast-drawer.svelte';
	import DeliveryRisks from './delivery-risks.svelte';
	import { addDays } from '../../../lib/quantities.js';
	import DeliveryTimeline, { PAST_DAYS } from './delivery-timeline.svelte';

	let { ctx }: { ctx: PageContext } = $props();

	const View = Schema.Literals(['timeline', 'risks']);
	const view = new PersistedState<typeof View.Type>('trade:plan', 'timeline', { schema: View });
	// a notice is about what is at risk
	if (typeof location !== 'undefined' && new URL(location.href).searchParams.has('risk'))
		view.current = 'risks';

	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	const read = $derived(stockReadFor(ctx));
	/** The first day the timeline was turned to. */
	let turned = $state.raw<PlainDate | null>(null);
	const from = $derived(turned ?? addDays(day.today, -PAST_DAYS));
	const pastRead = $derived(
		view.current === 'timeline' && from < day.today
			? pastLinesFor(ctx, day.today, { from, until: day.today })
			: null
	);
	const past = $derived(pastRead?.current?.order_lines.rows ?? []);
	const supply = $derived(
		read.current
			? stockAvailability(read.current, {
					today: day.today,
					now: Date.parse(clock.now),
					also: new Set(past.map(({ product }) => product))
				})
			: null
	);
	const failure = $derived(read.error?.message ?? null);

	const member = $derived(ctx.actor?.kind === 'member' ? ctx.actor : null);
	const readsAll = $derived(
		Boolean(
			member &&
			(member.admin ||
				ctx.policies.some((p) => ['manager', 'finance', 'crc', 'logistics'].includes(p)))
		)
	);
	const buys = $derived(ctx.policies.includes('procurement'));
	const own = (risk: Risk<ProductStock>) => risk.ownerId !== null && risk.ownerId === member?.id;
	// a salesperson puts their own right; whoever buys looks at what everyone is short of
	const risks = $derived(supply && risksOf(supply).filter((risk) => readsAll || buys || own(risk)));
	const canOpen = (risk: Risk<ProductStock>) =>
		readsAll || (buys && risk.line?.direction === 'purchasing') || own(risk);

	type Opened = {
		readonly product: string;
		readonly on: 'overview' | 'movements';
		readonly day: string | null;
	};
	let opened = $state.raw<Opened | null>(null);
	const openedProduct = $derived(
		supply?.products.find((product) => product.$id === opened?.product) ?? null
	);
</script>

{#snippet risksTab()}
	<DeliveryRisks
		{ctx}
		{risks}
		{failure}
		can_open={canOpen}
		on_product={(product) => (opened = { product, on: 'movements', day: null })}
	/>
{/snippet}
{#snippet timelineTab()}
	<DeliveryTimeline
		{ctx}
		products={supply?.products ?? null}
		{past}
		bind:turned
		{failure}
		on_open={(product, date) => {
			opened = { product, on: date === null ? 'overview' : 'movements', day: date };
		}}
	/>
{/snippet}
<Tabs
	value={view.current}
	on_value_change={(next) => (view.current = next === 'risks' ? 'risks' : 'timeline')}
	tabs={[
		{ name: 'timeline', title: ctx.t('plan.timeline.tab'), body: timelineTab },
		{
			name: 'risks',
			title: ctx.t('plan.risks.tab'),
			count: risks?.length ?? null,
			body: risksTab
		}
	]}
/>
<!-- it keeps the product it was given while it closes, so a read that drops the product takes only the sheet -->
{#each openedProduct ? [openedProduct] : [] as product (product.$id)}
	<StockForecastDrawer
		{ctx}
		{product}
		opens_on={opened?.on ?? 'overview'}
		on_day={opened?.day ?? null}
		on_close={() => {
			opened = null;
		}}
	/>
{/each}
