<script lang="ts">
	// The projection as a plan: every product on one board of days, past and ahead, with what might fail marked on it.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { PlainDate } from '@norbital-ai/fuselage';
	import { pastLinesFor, pastOthersFor, stockReadFor } from '../../../lib/cover.js';
	import type { Showing } from '../../../lib/delivery-board.js';
	import { risksOf, type Risk } from '../../../lib/delivery-risks.js';
	import { pastOthersOf } from '../../../lib/past-orders.js';
	import {
		freshAt,
		stockProjection,
		type ProjectedStock
	} from '../../../lib/stock-availability.js';
	import { addDays } from '../../../lib/quantities.js';
	import OverlayFailure from '../../../lib/ui/overlay-failure.svelte';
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
	// of the orders the reader may not open, the past days hold only how many and how much
	const pastSums = $derived(
		from < day.today ? pastOthersFor(ctx, day.today, { from, until: day.today }) : null
	);
	const past = $derived(pastRead?.current?.order_lines.rows ?? []);
	const pastOthers = $derived(
		pastRead?.current && pastSums?.current
			? pastOthersOf(pastSums.current.order_lines.rows, past, day.today)
			: []
	);
	const supply = $derived(
		read.current
			? stockProjection(read.current.answer, {
					today: day.today,
					also: new Set([...past, ...pastOthers].map(({ product }) => product)),
					others: read.current.others.rows
				})
			: null
	);
	// the lines of the past days read in part would leave orders out: then nothing is shown, and the reason is
	const failure = $derived(
		(read.error ?? pastRead?.error ?? pastSums?.error)?.message ??
			(pastRead?.current?.order_lines.next || pastSums?.current?.order_lines.next
				? ctx.t('stock.availability.incomplete')
				: null)
	);

	const member = $derived(ctx.actor?.kind === 'member' ? ctx.actor : null);
	const readsAll = $derived(
		Boolean(
			member &&
			(member.admin || ctx.policies.some((p) => ['manager', 'finance', 'logistics'].includes(p)))
		)
	);
	const buys = $derived(ctx.policies.includes('procurement'));
	const risks = $derived(supply ? risksOf(supply) : []);
	const own = (ownerId: string | null) => ownerId !== null && ownerId === member?.id;
	// a salesperson puts their own right; whoever buys looks at what everyone is short of
	const mine = (risk: Risk<ProjectedStock>) => readsAll || buys || own(risk.ownerId);
	type Opened = {
		readonly product: string;
		readonly on: 'overview' | 'movements';
		readonly showing: Showing;
	};
	let opened = $state.raw<Opened | null>(null);
	// the minute only says whether a product's stock is still fresh to reserve from, in its sheet
	const openedProduct = $derived.by(() => {
		const product = supply?.products.find((one) => one.$id === opened?.product);
		return product && supply ? freshAt(product, supply.freshness, Date.parse(clock.now)) : null;
	});
	// a product's sheet loads when one is first opened
	const drawer = () => import('../warehouse/stock-forecast-drawer.svelte');
</script>

<DeliveryBoard
	{ctx}
	products={failure === null ? (supply?.products ?? null) : null}
	{past}
	{pastOthers}
	{risks}
	{mine}
	{linked}
	bind:turned
	{failure}
	on_open={(next) => {
		// a product opens on its Outlook breakdown; a day or undated link opens those orders directly
		opened = {
			product: next.product,
			on: next.showing.kind === 'all' ? 'overview' : 'movements',
			showing: next.showing
		};
	}}
/>
<!-- it keeps the product it was given while it closes, so a read that drops the product takes only the sheet -->
{#each openedProduct ? [openedProduct] : [] as product (product.$id)}
	{#await drawer() then { default: StockForecastDrawer }}
		<StockForecastDrawer
			{ctx}
			{product}
			opens_on={opened?.on ?? 'overview'}
			showing={opened?.showing ?? { kind: 'all' }}
			on_close={() => {
				opened = null;
			}}
		/>
	{:catch failure}
		<OverlayFailure
			{ctx}
			title={product.product}
			{failure}
			on_close={() => {
				opened = null;
			}}
		/>
	{/await}
{/each}
