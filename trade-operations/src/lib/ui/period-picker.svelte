<script lang="ts">
	// The days a list or report covers, in one compact hairline-joined control ("Month | Dec 2026",
	// "Custom range | Dec 1 – Dec 15, 2026", or "All dates" when unfiltered). Optional arrows step
	// to the period before or after.
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Combobox, Icon, InputGroup, TimeInput, TimeRangeInput } from '@norbital-ai/ui';
	import { Inline } from '@norbital-ai/ui/layout';
	import {
		firstOfMonth,
		periodRange,
		periodSteps,
		shiftPeriod,
		switchPeriodStep,
		type Period
	} from '../../service/period/+service.js';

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
		/** Which date the period is of ("Order date"). */
		label: string;
		period: Period;
		/** Show previous/Today/next arrows beside the input group (default `true`). */
		paginate?: boolean;
		on_change: (next: Period) => void;
	} = $props();
	const day = ctx.clock('day');
	const held = $derived(periodRange(period, day.today));
	const holdsToday = $derived(held !== null && held.from <= day.today && day.today < held.until);
	const parseDate = (raw: unknown): PlainDate | null =>
		typeof raw === 'string' ? (PlainDate.parse(raw) ?? null) : null;
</script>

{#snippet field()}
	<InputGroup class="w-auto max-w-full" title={`${ctx.t('component.period')} · ${label}`}>
		<Combobox
			id={`${id}-step`}
			aria-label={ctx.t('component.period')}
			value={period.step}
			searchable={false}
			options={periodSteps.map((step) => ({
				value: step,
				label: ctx.t(`component.period_${step}`)
			}))}
			on_change={(next) => {
				const step = periodSteps.find((name) => name === next);
				if (step) on_change(switchPeriodStep(period, step, day.today));
			}}
		/>
		<!-- a picker made anew for its step: nothing typed for a month lingers in a year or range -->
		{#key period.step}
			{#if period.step === 'range' && held !== null}
				<TimeRangeInput
					{ctx}
					id={`${id}-range`}
					of="date"
					precision="day"
					aria-label={label}
					value={{ from: held.from, to: PlainDate.addDays(held.until, -1) }}
					on_change={(next) => {
						if (next !== null && typeof next === 'object' && !Array.isArray(next)) {
							const record = next as { readonly from?: unknown; readonly to?: unknown };
							const from = parseDate(record.from);
							const to = parseDate(record.to);
							if (from !== null || to !== null) {
								on_change({ step: 'range', on: from ?? to, to: to ?? from });
								return;
							}
						}
						on_change({ step: 'all', on: null, to: null });
					}}
				/>
			{:else if period.step !== 'all' && period.step !== 'range' && held !== null}
				{@const inputStep = period.step}
				<TimeInput
					{ctx}
					id={`${id}-on`}
					of="date"
					precision={inputStep}
					value={held.from}
					on_change={(next: string | null) =>
						on_change({
							step: inputStep,
							on: next === null ? null : (PlainDate.parse(next) ?? null),
							to: null
						})}
				/>
			{/if}
		{/key}
	</InputGroup>
{/snippet}

{#if paginate}
	<Inline align="center" gap="xs" class="flex-nowrap">
		{@render field()}
		<Inline align="center" gap="none" class="shrink-0 flex-nowrap">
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
				onclick={() =>
					on_change(
						period.step === 'range'
							? { step: 'range', on: firstOfMonth(day.today), to: day.today }
							: { step: period.step, on: null, to: null }
					)}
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
	</Inline>
{:else}
	{@render field()}
{/if}
