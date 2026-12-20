<script lang="ts">
	// The projection as a plan: every product on one board of days, past and ahead, with what might fail marked on it.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import { pastLinesFor, stockReadFor } from '../../../lib/cover.js';
	import { risksOf, type Risk } from '../../../lib/delivery-risks.js';
	import { stockAvailability, type ProductStock } from '../../../lib/stock-availability.js';
	import StockForecastDrawer from '../warehouse/stock-forecast-drawer.svelte';
	import { addDays } from '../../../lib/quantities.js';
	import DeliveryBoard, { PAST_DAYS } from './delivery-board.svelte';

	let { ctx }: { ctx: PageContext } = $props();

	// a notice is about what is at risk
	const linked = typeof location !== 'undefined' && new URL(location.href).searchParams.has('risk');

	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	const read = $derived(stockReadFor(ctx));
	/** The first day the timeline was turned to. */
	let turned = $state.raw<PlainDate | null>(null);
	const from = $derived(turned ?? addDays(day.today, -PAST_DAYS));
	const pastRead = $derived(
		from < day.today ? pastLinesFor(ctx, day.today, { from, until: day.today }) : null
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
	const risks = $derived(supply ? risksOf(supply) : []);
	const own = (ownerId: string | null) => ownerId !== null && ownerId === member?.id;
	// a salesperson puts their own right; whoever buys looks at what everyone is short of
	const mine = (risk: Risk<ProductStock>) => readsAll || buys || own(risk.ownerId);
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

<DeliveryBoard
	{ctx}
	products={supply?.products ?? null}
	{past}
	{risks}
	{mine}
	{linked}
	bind:turned
	{failure}
	on_open={(next) => {
		// a product opens on all its orders, the late ones first; a day on the orders of that day
		opened = { product: next.product, on: 'movements', day: next.day };
	}}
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
