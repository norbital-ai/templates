<script lang="ts">
	// The days a list shows: picked from one to another, or the day, week or month with one press, and stepped through.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Icon, TimeRangeInput } from '@norbital-ai/ui';
	import { Cluster, Inline } from '@norbital-ai/ui/layout';
	import { Schema } from 'effect';
	import { periodRange, shiftPeriod, type OrderPeriod } from '../../../lib/order-period.js';
	import { addDays } from '../../../lib/quantities.js';

	let {
		ctx,
		label,
		period,
		on_change
	}: {
		ctx: PageContext;
		/** Which date the period is of. */
		label: string;
		period: OrderPeriod;
		on_change: (next: OrderPeriod) => void;
	} = $props();
	/** With none chosen the list shows every order; choosing the same one again goes back to that. */
	const choices = ['day', 'week', 'month'] as const;
	const day = ctx.clock('day');
	const range = $derived(periodRange(period, day.today));
	const Days = Schema.Struct({
		from: Schema.NullOr(Schema.String),
		to: Schema.NullOr(Schema.String)
	});
	function pick(next: unknown) {
		const days = Schema.is(Days)(next) ? next : { from: null, to: null };
		const from = PlainDate.parse(days.from ?? days.to ?? '');
		const to = PlainDate.parse(days.to ?? days.from ?? '');
		on_change(from && to ? { span: 'range', on: from, to } : { span: 'all', on: null });
	}
</script>

<Cluster align="center" justify="end" gap="xs">
	<span class="whitespace-nowrap text-xs text-muted-foreground">{label}</span>
	<Inline align="center" gap="xs">
		<Button
			variant="ghost"
			size="icon"
			disabled={range === null}
			aria-label={ctx.t('component.period_previous')}
			onclick={() => on_change(shiftPeriod(period, day.today, -1))}
		>
			<Icon name="lucide:chevron-left" class="size-4" />
		</Button>
		<TimeRangeInput
			{ctx}
			of="date"
			precision="day"
			aria-label={label}
			placeholder={ctx.t('component.period_all')}
			value={range ? { from: range.from, to: addDays(range.until, -1) } : null}
			on_change={pick}
		/>
		<Button
			variant="ghost"
			size="icon"
			disabled={range === null}
			aria-label={ctx.t('component.period_next')}
			onclick={() => on_change(shiftPeriod(period, day.today, 1))}
		>
			<Icon name="lucide:chevron-right" class="size-4" />
		</Button>
	</Inline>
	<div role="group" aria-label={label}>
		<Inline align="center" gap="xs">
			{#each choices as span (span)}
				<Button
					variant={period.span === span ? 'default' : 'ghost'}
					aria-pressed={period.span === span}
					onclick={() =>
						on_change(
							period.span === span
								? { span: 'all', on: null }
								: { span, on: period.span === 'all' ? null : period.on }
						)}
				>
					{ctx.t(`component.period_${span}`)}
				</Button>
			{/each}
		</Inline>
	</div>
</Cluster>
