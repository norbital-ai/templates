<script lang="ts">
	// One product on one day, past or ahead, in five figures: what there was, what moves, what is left, and how many
	// orders go without.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { BigDecimal } from 'effect';
	import { shownText, shownUnit } from '../../../lib/cover.js';
	import ReportTotals from '../../../lib/ui/report-totals.svelte';

	let {
		ctx,
		unit,
		before,
		out,
		in: coming,
		after,
		affected
	}: {
		ctx: PageContext;
		unit: string | null;
		before: BigDecimal.BigDecimal | null;
		out: BigDecimal.BigDecimal;
		in: BigDecimal.BigDecimal;
		after: BigDecimal.BigDecimal | null;
		/** `null` while the orders are read. */
		affected: number | null;
	} = $props();
	const told = (value: BigDecimal.BigDecimal | null) => {
		const text = shownText(ctx, value, unit);
		return text === null ? '—' : `${text} ${shownUnit(ctx, unit)}`;
	};
	const figures = $derived([
		{ label: ctx.t('plan.day.before'), value: told(before) },
		{ label: ctx.t('plan.day.out'), value: told(out) },
		{ label: ctx.t('plan.day.in'), value: told(coming) },
		{ label: ctx.t('plan.day.after'), value: told(after) },
		{ label: ctx.t('plan.day.affected'), value: affected === null ? '—' : String(affected) }
	]);
</script>

<ReportTotals rows={[{ key: 'day', figures }]} labels={figures.map(({ label }) => label)} />
