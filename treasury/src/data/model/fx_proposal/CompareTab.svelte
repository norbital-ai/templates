<script lang="ts">
	import { Effect } from 'effect';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Table, TableSkeleton } from '@norbital-ai/ui';
	import { dealView, odds, pairHistory, play, toFxDealRow } from '../../../service/fx/+service.ts';
	import {
		CHANGES,
		cachedReport,
		together,
		viewerCacheKey
	} from '../../../lib/report-cache.svelte.js';

	let {
		ctx,
		proposalId,
		today
	}: {
		ctx: PageContext<'treasury' | 'finance' | 'viewer'>;
		proposalId: Id<'fx_proposal'>;
		today: string;
	} = $props();

	const t = ctx.t;
	const numberFmt = $derived(new Intl.NumberFormat(ctx.locale));

	const watch = $derived(
		together([
			ctx.query.fx_deal({
				name: 'default',
				where: { proposal: { eq: proposalId } },
				aggregate: CHANGES
			}),
			ctx.query.fx_rate({ name: 'default', aggregate: CHANGES })
		])
	);

	const snapshot = cachedReport({
		key: () => `${viewerCacheKey(ctx)}:${proposalId}:${today}`,
		first: () => watch.current,
		load: () =>
			ctx
				.run('hedging_snapshot', { scope: 'proposal', proposal: proposalId })
				.pipe(
					Effect.flatMap((res) =>
						res.scope === 'proposal'
							? Effect.succeed(res)
							: Effect.fail(new Error('unexpected scope'))
					)
				)
	});

	const deals = $derived((snapshot.current?.deals ?? []).map(toFxDealRow));
	const rates = $derived(snapshot.current?.rates ?? []);

	const pct = (n: number | null) => (n === null ? '—' : `${(n * 100).toFixed(0)}%`);
	const span = (all: readonly (number | null)[], f: (n: number) => string) => {
		const xs = all.filter((x): x is number => x !== null);
		if (xs.length === 0) return '—';
		const [lo, hi] = [Math.min(...xs), Math.max(...xs)];
		return lo === hi ? f(lo) : `${f(lo)} – ${f(hi)}`;
	};

	const columns = $derived(
		deals.map((d) => {
			const v = dealView(d, rates, today);
			const o =
				v.spot === null
					? null
					: odds(
							d,
							v.open,
							pairHistory(d.pair, rates),
							v.spot,
							today,
							v.worked.target_used,
							v.usdPerQuote,
							d.id
						);
			const list = o !== null && o.ok ? o.odds : [];
			const largest = Math.max(
				0,
				...v.open.map((f) =>
					Number(f.leveraged_notional ?? d.leveraged_notional ?? f.notional ?? d.notional ?? 0)
				)
			);
			const strike = d.strike === null ? null : Number(d.strike);
			const at = (p: number) => {
				if (v.spot === null) return '—';
				const spot = v.spot;
				const played = play(
					d,
					v.open,
					() => spot * (1 + p / 100),
					v.worked.target_used,
					v.usdPerQuote
				);
				return played.usd === null ? '—' : numberFmt.format(Math.round(played.usd));
			};
			return {
				id: d.id,
				name: d.notes ?? `${d.pair} ${d.structure}`,
				rows: new Map<string, string>(
					Object.entries({
						structure: t(`models.fx_deal.fields.structure.${d.structure}`),
						side: d.side === null ? '—' : t(`models.fx_deal.fields.side.${d.side}`),
						strike:
							strike === null
								? '—'
								: `${strike}${v.spot === null ? '' : ` (${((strike / v.spot - 1) * 100).toFixed(2)}%)`}`,
						knock_out:
							d.knock_out === null
								? '—'
								: `${d.knock_out} (${v.position?.ko_distance_pct?.toFixed(1) ?? '—'}%)`,
						target: d.target ?? '—',
						left: String(v.open.length),
						largest: numberFmt.format(largest),
						p_knock_out: span(
							list.map((x) => x.p_knock_out),
							pct
						),
						p_target: span(
							list.map((x) => x.p_target),
							pct
						),
						p_pays: span(
							list.map((x) => x.p_pays),
							pct
						),
						bad: span(
							list.map((x) => x.bad),
							(n) => `USD ${numberFmt.format(Math.round(n))}`
						),
						...Object.fromEntries([-6, -4, -2, 0, 2, 4, 6].map((p) => [`at_${p}`, at(p)]))
					})
				)
			};
		})
	);

	const LABELS = $derived([
		['structure', t('fx.compare.structure')],
		['side', t('fx.compare.side')],
		['strike', t('fx.compare.strike')],
		['knock_out', t('fx.compare.knock_out')],
		['target', t('fx.compare.target')],
		['left', t('fx.compare.left')],
		['largest', t('fx.compare.largest')],
		['p_knock_out', t('fx.compare.p_knock_out')],
		['p_target', t('fx.compare.p_target')],
		['p_pays', t('fx.compare.p_pays')],
		['bad', t('fx.compare.bad')],
		...[-6, -4, -2, 0, 2, 4, 6].map((p) => [
			`at_${p}`,
			t('fx.compare.at', { pct: p > 0 ? `+${p}` : String(p) })
		])
	] as const);

	type ComparisonRow = {
		readonly id: string;
		readonly metric: string;
		readonly [col: string]: string;
	};
	const comparisonRows = $derived<readonly ComparisonRow[]>(
		LABELS.map(([key, label]) => ({
			id: key,
			metric: label,
			...Object.fromEntries(columns.map((c) => [c.id, c.rows.get(key) ?? '—']))
		}))
	);
</script>

{#if snapshot.current === undefined}
	<div aria-busy="true"><TableSkeleton /></div>
{:else}
	<div class="compare-table">
		<Table
			{ctx}
			of={comparisonRows}
			key="fx-proposal-comparison"
			layout="grid"
			controlled
			embedded
			toolbar={false}
			columns={[
				{ field: 'metric', label: '', kind: { kind: 'text' } },
				...columns.map((c) => ({
					field: c.id,
					label: c.name,
					kind: { kind: 'text' as const },
					align: 'end' as const
				}))
			]}
		/>
	</div>
{/if}

<style>
	.compare-table :global([data-column='metric']),
	.compare-table :global([data-column-cell='metric']) {
		position: sticky;
		left: 0;
		box-shadow: inset -1px 0 0 0 var(--color-border);
	}
	.compare-table :global([data-column='metric']) {
		z-index: 25;
		background: var(--color-surface-table-header, var(--color-muted));
	}
	.compare-table :global([data-column-cell='metric']) {
		z-index: 10;
		background: var(--color-card);
	}
</style>
