<script lang="ts">
	// One product on one day in figures that add up: the balance before, changed by what the day moved, is the balance
	// after. On a day that has passed they are Kingdee's books; today and after, what is planned.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { ScaledDecimal } from '@norbital-ai/fuselage/pure';
	import { shownText, shownUnit, signedText } from '../../../lib/cover.js';
	import type { DayFigures } from '../../../service/delivery_board/+service.js';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';

	let {
		ctx,
		unit,
		day,
		affected
	}: {
		ctx: PageContext;
		unit: string | null;
		day: DayFigures;
		/** On a day that has passed, the orders not fulfilled; from today on, the orders short from that day on. `null` while they are read. */
		affected: number | null;
	} = $props();
	const told = (text: string | null) => (text === null ? '—' : `${text} ${shownUnit(ctx, unit)}`);
	const plain = (value: ScaledDecimal | null) => told(shownText(ctx, value, unit));
	const figures = $derived([
		{ label: ctx.t('plan.day.before'), value: plain(day.before) },
		...(day.kind === 'past'
			? [{ label: ctx.t('plan.day.change'), value: told(signedText(ctx, day.change, unit)) }]
			: [
					...(day.kind === 'today'
						? [{ label: ctx.t('plan.day.reserved'), value: plain(day.reserved) }]
						: []),
					{ label: ctx.t('plan.day.out'), value: plain(day.out) },
					{ label: ctx.t('plan.day.in'), value: plain(day.in) }
				]),
		{ label: ctx.t('plan.day.after'), value: plain(day.after) },
		{
			label: ctx.t(day.kind === 'past' ? 'plan.day.unfulfilled' : 'plan.day.affected'),
			value: affected === null ? '—' : String(affected)
		}
	]);
</script>

<ReportTotals rows={[{ key: 'day', figures }]} labels={figures.map(({ label }) => label)} />
