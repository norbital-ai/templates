<script lang="ts">
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Editor, Icon, SegmentedControl, format } from '@norbital-ai/ui';
	import { Inline } from '@norbital-ai/ui/layout';
	import { periodRange, shiftPeriod, spans, type OrderPeriod } from '../../../lib/order-period.js';
	import { addDays } from '../../../lib/stock-reservations.js';

	let {
		ctx,
		period,
		on_change
	}: {
		ctx: PageContext;
		period: OrderPeriod;
		on_change: (next: OrderPeriod) => void;
	} = $props();
	const day = ctx.clock('day');
	const range = $derived(periodRange(period, day.today));
	const shown = (date: PlainDate) => format({ kind: 'date' }, date, { locale: ctx.locale });
</script>

<Inline align="center" gap="xs">
	{#if range}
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
	{/if}
	<SegmentedControl
		label={ctx.t('component.period_label')}
		value={period.span}
		on_change={(span) => on_change({ span, on: period.on })}
		options={spans.map((span) => ({ value: span, label: ctx.t(`component.period_${span}`) }))}
	/>
</Inline>
