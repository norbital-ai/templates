<script lang="ts">
	// What a period's sales or purchase orders add up to, over their list. A figure waits as a dash, so the
	// row keeps its height and its three places while it loads; the amounts, in more than one currency, get the most room.
	import type { Row } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { format } from '@norbital-ai/ui';
	import type { OrderTotals } from '../../service/order_trade/+service.js';

	let {
		ctx,
		direction,
		summary,
		failed
	}: {
		ctx: PageContext;
		direction: Row<'orders'>['direction'];
		summary: OrderTotals | null;
		failed: boolean;
	} = $props();
	const shown = <R,>(rows: readonly R[] | undefined, text: (row: R) => string) =>
		rows?.length ? rows.map(text).join(' · ') : summary ? '0' : '—';
</script>

<div class="@container min-w-0 shrink-0">
	<dl
		aria-busy={summary === null && !failed}
		class="rounded-control border-border bg-surface-card grid min-w-0 items-baseline gap-x-6 gap-y-1 border px-4 py-2 text-sm @xl:grid-cols-[1fr_1fr_2fr]
	[&_dd]:min-w-0 [&_dd]:break-words [&_dd]:font-medium [&_dd]:tabular-nums [&_dt]:shrink-0 [&_dt]:text-muted-foreground [&_dt]:text-xs
	[&>div]:flex [&>div]:min-w-0 [&>div]:items-baseline [&>div]:gap-2"
	>
		{#if failed}
			<div>
				<dt>{ctx.t('component.order_totals')}</dt>
				<dd class="text-destructive">{ctx.t('component.order_totals_failed')}</dd>
			</div>
		{:else}
			<div>
				<dt>
					{ctx.t(direction === 'sales' ? 'component.sales_orders' : 'component.purchase_orders')}
				</dt>
				<dd>{summary ? summary.orders : '—'}</dd>
			</div>
			<div>
				<dt>{ctx.t('component.order_total_quantity')}</dt>
				<dd>
					{shown(
						summary?.quantity,
						({ quantity, unit }) =>
							`${format({ kind: 'decimal', scale: 3 }, quantity, { locale: ctx.locale })} ${unit}`
					)}
				</dd>
			</div>
			<div>
				<dt>{ctx.t(`component.order_total_amount.${direction}`)}</dt>
				<dd>
					{shown(summary?.amount, ({ amount, currency }) =>
						format({ kind: 'money', currency }, amount, { locale: ctx.locale, currency })
					)}
				</dd>
			</div>
		{/if}
	</dl>
</div>
