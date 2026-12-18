<script lang="ts">
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Editor, Icon, format } from '@norbital-ai/ui';
	import { Cluster, Inline } from '@norbital-ai/ui/layout';
	import { periodRange, shiftPeriod, type OrderPeriod } from '../../../lib/order-period.js';
	import { addDays } from '../../../lib/stock-on-hand.js';

	let {
		ctx,
		period,
		on_change
	}: {
		ctx: PageContext;
		period: OrderPeriod;
		on_change: (next: OrderPeriod) => void;
	} = $props();
	/** With none chosen the list shows every order; choosing the same one again goes back to that. */
	const choices = ['day', 'week', 'month'] as const;
	const day = ctx.clock('day');
	const range = $derived(periodRange(period, day.today));
	const shown = (date: PlainDate) => format({ kind: 'date' }, date, { locale: ctx.locale });
</script>

<Cluster align="center" justify="end" gap="xs">
	{#if range}
		<Inline align="center" gap="xs">
			<Button
				variant="ghost"
				size="icon"
				aria-label={ctx.t('component.period_previous')}
				onclick={() => on_change(shiftPeriod(period, day.today, -1))}
			>
				<Icon name="lucide:chevron-left" class="size-4" />
			</Button>
			{#if period.span === 'day'}
				<div class="w-36">
					<Editor
						{ctx}
						kind={{ kind: 'date' }}
						name="order_period"
						id="order-period"
						value={range.from}
						on_change={(next) => {
							if (typeof next === 'string' && PlainDate.parse(next))
								on_change({ ...period, on: next });
						}}
					/>
				</div>
			{:else}
				<span class="whitespace-nowrap px-1 text-sm tabular-nums">
					{shown(range.from)} – {shown(addDays(range.until, -1))}
				</span>
			{/if}
			<Button
				variant="ghost"
				size="icon"
				aria-label={ctx.t('component.period_next')}
				onclick={() => on_change(shiftPeriod(period, day.today, 1))}
			>
				<Icon name="lucide:chevron-right" class="size-4" />
			</Button>
		</Inline>
	{/if}
	<div role="group" aria-label={ctx.t('component.period_label')}>
		<Inline gap="xs">
			{#each choices as span (span)}
				<Button
					variant={period.span === span ? 'default' : 'ghost'}
					aria-pressed={period.span === span}
					onclick={() => on_change({ span: period.span === span ? 'all' : span, on: period.on })}
				>
					{ctx.t(`component.period_${span}`)}
				</Button>
			{/each}
		</Inline>
	</div>
</Cluster>
