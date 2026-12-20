<script lang="ts">
	// One product on one day in five figures. From today on they add up: what there is, less what goes out, plus what
	// comes in, is what is left; and how many orders go without. On a day that has passed, the balances are Kingdee's
	// stock and the rest is what was planned for that day, which need not be what moved.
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
		affected,
		past = false
	}: {
		ctx: PageContext;
		unit: string | null;
		before: BigDecimal.BigDecimal | null;
		out: BigDecimal.BigDecimal;
		in: BigDecimal.BigDecimal;
		after: BigDecimal.BigDecimal | null;
		/** `null` while the orders are read. */
		affected: number | null;
		past?: boolean;
	} = $props();
	const told = (value: BigDecimal.BigDecimal | null) => {
		const text = shownText(ctx, value, unit);
		return text === null ? '—' : `${text} ${shownUnit(ctx, unit)}`;
	};
	const count = $derived(affected === null ? '—' : String(affected));
	const figures = $derived(
		past
			? [
					{ label: ctx.t('plan.day.before'), value: told(before) },
					{ label: ctx.t('plan.day.after'), value: told(after) },
					{ label: ctx.t('plan.day.planned_out'), value: told(out) },
					{ label: ctx.t('plan.day.planned_in'), value: told(coming) },
					{ label: ctx.t('plan.day.unfulfilled'), value: count }
				]
			: [
					{ label: ctx.t('plan.day.before'), value: told(before) },
					{ label: ctx.t('plan.day.out'), value: told(out) },
					{ label: ctx.t('plan.day.in'), value: told(coming) },
					{ label: ctx.t('plan.day.after'), value: told(after) },
					{ label: ctx.t('plan.day.affected'), value: count }
				]
	);
</script>

<ReportTotals rows={[{ key: 'day', figures }]} labels={figures.map(({ label }) => label)} />
