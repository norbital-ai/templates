<script lang="ts">
	// What a period's sales orders add up to, as the row under their list. A figure waits as a dash, so the row keeps its
	// height and its three places while it loads.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { format } from '@norbital-ai/ui';
	import type { SalesTotals } from '../sales-summary.js';

	let { ctx, summary, failed }: { ctx: PageContext; summary: SalesTotals | null; failed: boolean } =
		$props();
	const shown = <R,>(rows: readonly R[] | undefined, text: (row: R) => string) =>
		rows?.length ? rows.map(text).join(' · ') : summary ? '0' : '—';
</script>

<dl
	aria-busy={summary === null && !failed}
	class="rounded-control border-border bg-surface-card grid min-w-0 shrink-0 items-baseline gap-x-6 gap-y-1 border px-4 py-2 text-sm sm:grid-cols-3
	[&_dd]:min-w-0 [&_dd]:break-words [&_dd]:font-medium [&_dd]:tabular-nums [&_dt]:shrink-0 [&_dt]:text-muted-foreground [&_dt]:text-xs
	[&>div]:flex [&>div]:min-w-0 [&>div]:items-baseline [&>div]:gap-2"
>
	{#if failed}
		<div>
			<dt>{ctx.t('component.sales_summary')}</dt>
			<dd class="text-destructive">{ctx.t('component.sales_summary_failed')}</dd>
		</div>
	{:else}
		<div>
			<dt>{ctx.t('component.sales_orders')}</dt>
			<dd>{summary ? summary.orders : '—'}</dd>
		</div>
		<div>
			<dt>{ctx.t('component.sales_total_quantity')}</dt>
			<dd>
				{shown(
					summary?.quantity,
					({ quantity, unit }) =>
						`${format({ kind: 'decimal', scale: 3 }, quantity, { locale: ctx.locale })} ${unit}`
				)}
			</dd>
		</div>
		<div>
			<dt>{ctx.t('component.sales_total_revenue')}</dt>
			<dd>
				{shown(summary?.revenue, ({ revenue, currency }) =>
					format({ kind: 'money', currency }, revenue, { locale: ctx.locale, currency })
				)}
			</dd>
		</div>
	{/if}
</dl>
