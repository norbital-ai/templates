<script lang="ts">
	// The days a list or report covers, in one field: how long a period is on its left, which one on its right (every
	// date has none), and the arrows step to the one before or after; Today goes back to the one holding today. The field
	// keeps its width whatever it says, so the arrows and Today stay put and pressing one again presses the same.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Combobox, Icon, InputGroup, TimeInput } from '@norbital-ai/ui';
	import { Cluster, Inline } from '@norbital-ai/ui/layout';
	import { periodRange, periodSteps, shiftPeriod, type Period } from '../period.js';

	let {
		ctx,
		id,
		label,
		period,
		paginate = true,
		on_change
	}: {
		ctx: PageContext;
		/** Prefixes the ids of the field's two parts. */
		id: string;
		/** Which date the period is of. */
		label: string;
		period: Period;
		/** Show previous/Today/next arrows beside the input group (default `true`). */
		paginate?: boolean;
		on_change: (next: Period) => void;
	} = $props();
	const day = ctx.clock('day');
	const held = $derived(periodRange(period, day.today));
	const holdsToday = $derived(held !== null && held.from <= day.today && day.today < held.until);
</script>

{#snippet field()}
	<InputGroup {label} for={`${id}-step`} class="min-w-80">
		<Combobox
			id={`${id}-step`}
			value={period.step}
			searchable={false}
			options={periodSteps.map((step) => ({
				value: step,
				label: ctx.t(`component.period_${step}`)
			}))}
			on_change={(next) => {
				const step = periodSteps.find((name) => name === next);
				if (step) on_change({ ...period, step });
			}}
		/>
		<!-- a picker made anew for its step: nothing typed for a month lingers in a year -->
		{#key period.step}
			{#if period.step !== 'all' && held !== null}
				<TimeInput
					{ctx}
					id={`${id}-on`}
					of="date"
					precision={period.step}
					value={held.from}
					on_change={(next: string | null) =>
						on_change({ ...period, on: next === null ? null : (PlainDate.parse(next) ?? null) })}
				/>
			{/if}
		{/key}
	</InputGroup>
{/snippet}

{#if paginate}
	<Cluster align="center" gap="xs">
		{@render field()}
		<Inline align="center" gap="none">
			<Button
				variant="ghost"
				size="icon"
				disabled={held === null}
				aria-label={ctx.t('component.period_previous')}
				onclick={() => on_change(shiftPeriod(period, day.today, -1))}
			>
				<Icon name="lucide:chevron-left" class="size-4" />
			</Button>
			<Button
				variant="ghost"
				disabled={held === null || holdsToday}
				onclick={() => on_change({ ...period, on: null })}
			>
				{ctx.t('component.period_today')}
			</Button>
			<Button
				variant="ghost"
				size="icon"
				disabled={held === null}
				aria-label={ctx.t('component.period_next')}
				onclick={() => on_change(shiftPeriod(period, day.today, 1))}
			>
				<Icon name="lucide:chevron-right" class="size-4" />
			</Button>
		</Inline>
	</Cluster>
{:else}
	{@render field()}
{/if}
