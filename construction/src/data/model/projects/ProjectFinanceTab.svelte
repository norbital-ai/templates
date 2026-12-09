<script lang="ts">
	/**
	 * Project Hub → Finance tab: Overview KPIs & cashflow chart, Catalog Cashflow Ledger,
	 * Client Contracts, Subcontracts, and Ad-hoc Costs.
	 */
	import type { Row } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Alert, Badge, Chart, Show, Spinner, Surface, Table, Tabs } from '@norbital-ai/ui';
	import { Bound, Grid, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { BigDecimal } from 'effect';
	import { computeCatalogCashflowBreakdown } from '../../../lib/commercial/analytics.js';
	import {
		clampPct,
		divSafe,
		formatTrimmed,
		HUNDRED,
		moneyStr,
		toDecimal,
		toNumber,
		ZERO
	} from '../../../lib/commercial/decimal.js';

	let {
		ctx,
		record,
		today,
		onCreateContract,
		onCreateAdhocCost
	}: {
		ctx: PageContext;
		record: Row<'projects'>;
		today: string;
		onCreateContract: (
			direction: 'upstream' | 'downstream',
			contract_type: 'main_contract' | 'subcontract'
		) => void;
		onCreateAdhocCost: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const money = { kind: 'money', currency: 'currency' } as const;

	const IN_FORCE = ['active', 'completed'] as const;
	/** The cash documents: purchase and delivery orders commit or deliver, they never move cash. */
	const CASH_DOCS = ['invoice', 'progress_claim', 'credit_note'] as const;
	const CASH_BUCKETS = [
		'doc_type',
		'direction',
		'status',
		{ month: 'paid_date' },
		{ month: 'due_date' },
		{ month: 'issue_date' }
	] as const;
	/** Issued and later documents count towards projected cashflow; drafts and disputes only chart. */
	const PROJECTED = new Set<Row<'commercial_documents'>['status']>([
		'issued',
		'verified',
		'certified',
		'paid'
	]);
	const TWO = BigDecimal.fromBigInt(2n);

	// Every figure is a SQL aggregate over the project's whole history, never a page of rows.
	const kpiQuery = $derived(
		ctx.query({
			contracts: {
				where: { project_id: { eq: record.id }, status: { in: [...IN_FORCE] } },
				aggregate: { by: ['direction'], sum: ['contract_value'] }
			},
			tasks: {
				where: { project_id: { eq: record.id }, status: { ne: 'cancelled' } },
				aggregate: { avg: ['progress_pct'] }
			},
			commercial_documents: {
				where: {
					project_id: { eq: record.id },
					status: { ne: 'cancelled' },
					doc_type: { in: [...CASH_DOCS] }
				},
				aggregate: { by: [...CASH_BUCKETS], sum: ['net_amount'] }
			}
		})
	);
	/** Credit notes stored as negative amounts, bucketed alike: a credit note always reduces cash (−|amount|). */
	const negativeCreditQuery = $derived(
		ctx.query({
			commercial_documents: {
				where: {
					project_id: { eq: record.id },
					status: { ne: 'cancelled' },
					doc_type: { eq: 'credit_note' },
					net_amount: { lt: 0 }
				},
				aggregate: { by: [...CASH_BUCKETS], sum: ['net_amount'] }
			}
		})
	);
	// The catalog ledger reads priced lines (JSON), which no aggregate can sum: every row in scope, unpaged, so a
	// project past the read cap fails loudly rather than dropping documents.
	const ledgerQuery = $derived(
		ctx.query({
			contracts: {
				where: { project_id: { eq: record.id }, status: { in: [...IN_FORCE] } },
				fields: ['direction', 'status', 'lines']
			},
			commercial_documents: {
				where: { project_id: { eq: record.id }, status: { ne: 'cancelled' } },
				fields: ['doc_type', 'direction', 'status', 'lines']
			},
			adhoc_costs: {
				where: { project_id: { eq: record.id }, status: { ne: 'cancelled' } },
				fields: ['status', 'title', 'unit', 'amount'],
				catalog_item_id: { fields: ['code', 'name'] }
			},
			cost_estimates: {
				where: { project_id: { eq: record.id } },
				fields: ['status', 'bim_assets'],
				limit: 1
			}
		})
	);

	const overview = $derived.by(() => {
		const kpi = kpiQuery.current;
		const negative = negativeCreditQuery.current;
		if (!kpi || !negative) return null;
		const contractSum = (direction: Row<'contracts'>['direction']) =>
			toDecimal(kpi.contracts.rows.find((r) => r.key.direction === direction)?.sum?.contract_value);
		const revised = contractSum('upstream');
		const downstream = contractSum('downstream');
		const marginPct = BigDecimal.isPositive(revised)
			? BigDecimal.multiply(divSafe(BigDecimal.subtract(revised, downstream), revised), HUNDRED)
			: ZERO;

		type CashKey = (typeof kpi.commercial_documents.rows)[number]['key'];
		const keyOf = (k: CashKey) =>
			[k.doc_type, k.direction, k.status, k.paid_date, k.due_date, k.issue_date].join('|');
		const negativeByKey = new Map(
			negative.commercial_documents.rows.map(
				(b) => [keyOf(b.key), toDecimal(b.sum?.net_amount)] as const
			)
		);
		const months = new Map<
			string,
			{ inflow: BigDecimal.BigDecimal; outflow: BigDecimal.BigDecimal }
		>();
		let projected = ZERO;
		for (const b of kpi.commercial_documents.rows) {
			const net = toDecimal(b.sum?.net_amount);
			// Σ −|x| = −Σx + 2·Σ(x < 0)
			const signed =
				b.key.doc_type === 'credit_note'
					? BigDecimal.sum(
							BigDecimal.negate(net),
							BigDecimal.multiply(TWO, negativeByKey.get(keyOf(b.key)) ?? ZERO)
						)
					: net;
			const month = (b.key.paid_date ?? b.key.due_date ?? b.key.issue_date ?? today).slice(0, 7);
			const bucket = months.get(month) ?? { inflow: ZERO, outflow: ZERO };
			if (b.key.direction === 'inflow') bucket.inflow = BigDecimal.sum(bucket.inflow, signed);
			else bucket.outflow = BigDecimal.sum(bucket.outflow, signed);
			months.set(month, bucket);
			if (PROJECTED.has(b.key.status)) {
				projected =
					b.key.direction === 'inflow'
						? BigDecimal.sum(projected, signed)
						: BigDecimal.subtract(projected, signed);
			}
		}
		return {
			revised_contract_sum: moneyStr(revised),
			committed_downstream: moneyStr(downstream),
			projected_margin_pct: formatTrimmed(marginPct, 1),
			overall_progress_pct: formatTrimmed(clampPct(toDecimal(kpi.tasks.avg?.progress_pct)), 1),
			net_projected_cashflow: moneyStr(projected),
			months: [...months.entries()]
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([month, b]) => ({
					month,
					[t('cashflow.series_in')]: toNumber(moneyStr(b.inflow)),
					[t('cashflow.series_out')]: toNumber(moneyStr(b.outflow))
				}))
		};
	});
	const overviewError = $derived(kpiQuery.error ?? negativeCreditQuery.error);
	const catalogLedgerRows = $derived.by(() => {
		const data = ledgerQuery.current;
		if (!data) return [];
		const est = data.cost_estimates.rows[0];
		const bimAssets = est && est.status !== 'void' ? (est.bim_assets ?? []) : [];
		const breakdown = computeCatalogCashflowBreakdown({
			bim_assets: bimAssets,
			adhoc_costs: data.adhoc_costs.rows.map((c) => ({
				status: c.status,
				catalog_code: c.catalog_item_id?.code ?? null,
				catalog_name: c.catalog_item_id?.name ?? null,
				title: c.title,
				unit: c.unit,
				amount: c.amount
			})),
			contracts: data.contracts.rows,
			documents: data.commercial_documents.rows
		});
		return breakdown.rows.map((r) => ({
			...r,
			id: r.code,
			source_label:
				r.source === 'adhoc_catalog'
					? t('priced_lines.badge_catalog')
					: t('priced_lines.badge_bim'),
			currency: record.currency ?? 'SGD'
		}));
	});
	const hasAnyKpi = $derived(
		overview !== null &&
			(toNumber(overview.revised_contract_sum) !== 0 ||
				toNumber(overview.committed_downstream) !== 0 ||
				toNumber(overview.net_projected_cashflow) !== 0 ||
				toNumber(overview.projected_margin_pct) !== 0 ||
				toNumber(overview.overall_progress_pct) !== 0)
	);
</script>

{#snippet financeOverviewTab()}
	<Scroll name={t('finance.overview')} size="fill" inset>
		<Surface tone="card" padding="md" radius="control">
			<Stack gap="md" divided>
				{#if overviewError}
					<Alert.Root variant="destructive">
						<Alert.Title>{overviewError.message}</Alert.Title>
					</Alert.Root>
				{:else if overview === null}
					<Inline gap="sm" align="center" aria-busy="true">
						<Spinner />
						<span class="text-sm text-muted-foreground">{t('component.loading_summary')}</span>
					</Inline>
				{:else if hasAnyKpi}
					<Grid minimum="compact" gap="md">
						{#if toNumber(overview.revised_contract_sum) !== 0}
							<Stack gap="xs">
								<Inline gap="xs" align="center" class="min-h-5">
									<Badge variant="success">{t('cashflow.side_in')}</Badge>
									<span class="text-meta">{t('commercial.revised_contract_sum')}</span>
								</Inline>
								<span class="text-metric text-foreground">
									<Show
										{ctx}
										kind={money}
										value={overview.revised_contract_sum}
										row={{ currency: record.currency }}
									/>
								</span>
							</Stack>
						{/if}
						{#if toNumber(overview.committed_downstream) !== 0}
							<Stack gap="xs">
								<Inline gap="xs" align="center" class="min-h-5">
									<Badge variant="warning">{t('cashflow.side_out')}</Badge>
									<span class="text-meta">{t('commercial.committed_subcon')}</span>
								</Inline>
								<span class="text-metric text-foreground">
									<Show
										{ctx}
										kind={money}
										value={overview.committed_downstream}
										row={{ currency: record.currency }}
									/>
								</span>
							</Stack>
						{/if}
						{#if toNumber(overview.net_projected_cashflow) !== 0}
							<Stack gap="xs">
								<Inline gap="xs" align="center" class="min-h-5">
									<Badge variant="outline">{t('cashflow.side_net')}</Badge>
									<span class="text-meta">{t('cashflow.net_projected')}</span>
								</Inline>
								<span class="text-metric text-foreground">
									<Show
										{ctx}
										kind={money}
										value={overview.net_projected_cashflow}
										row={{ currency: record.currency }}
									/>
								</span>
							</Stack>
						{/if}
						{#if toNumber(overview.projected_margin_pct) !== 0}
							<Stack gap="xs">
								<Inline gap="xs" align="center" class="min-h-5">
									<Badge variant="outline">{t('cashflow.side_net')}</Badge>
									<span class="text-meta">{t('commercial.projected_margin')}</span>
								</Inline>
								<span class="text-metric text-foreground">
									{t('commercial.margin_pct_value', { pct: overview.projected_margin_pct })}
								</span>
							</Stack>
						{/if}
						{#if toNumber(overview.overall_progress_pct) !== 0}
							<Stack gap="xs">
								<Inline gap="xs" align="center" class="min-h-5">
									<span class="text-meta">{t('commercial.overall_progress')}</span>
								</Inline>
								<span class="text-metric text-foreground">{overview.overall_progress_pct}%</span>
							</Stack>
						{/if}
					</Grid>
				{/if}

				<Bound height="18rem">
					<Chart
						{ctx}
						of={overview?.months ?? []}
						x="month"
						y={[t('cashflow.series_in'), t('cashflow.series_out')]}
						kind="bar"
						title={t('cashflow.ledger_chart')}
					/>
				</Bound>
			</Stack>
		</Surface>
	</Scroll>
{/snippet}

{#snippet cashflowLedgerTab()}
	{#if ledgerQuery.loading && !ledgerQuery.current}
		<Bound size="content" inset>
			<Inline gap="sm" align="center" aria-busy="true">
				<Spinner />
				<span class="text-sm text-muted-foreground">{t('component.loading_summary')}</span>
			</Inline>
		</Bound>
	{:else if ledgerQuery.error}
		<Bound size="content" inset>
			<Alert.Root variant="destructive">
				<Alert.Title>{ledgerQuery.error.message}</Alert.Title>
			</Alert.Root>
		</Bound>
	{:else}
		<Table
			{ctx}
			of={catalogLedgerRows}
			key={`project:cashflow-ledger:${record.id}`}
			toolbar={{
				title: t('commercial.tab_cashflow_ledger'),
				description: t('cashflow.ledger_description'),
				export: true,
				select: false,
				new: false
			}}
			columns={[
				{ field: 'code', label: t('commercial.col_code') },
				{ field: 'name', label: t('commercial.col_item') },
				{ field: 'source_label', label: t('priced_lines.col_source') },
				{ field: 'so_value', label: t('commercial.col_so'), kind: money, align: 'end' },
				{ field: 'estimated_budget', label: t('commercial.col_budget'), kind: money, align: 'end' },
				{ field: 'po_committed', label: t('commercial.col_po'), kind: money, align: 'end' },
				{
					field: 'delivered_value',
					label: t('commercial.col_delivered'),
					kind: money,
					align: 'end'
				},
				{
					field: 'invoiced_outflow',
					label: t('commercial.col_invoiced'),
					kind: money,
					align: 'end'
				},
				{ field: 'paid_outflow', label: t('commercial.col_paid'), kind: money, align: 'end' },
				{
					field: 'budget_variance',
					label: t('commercial.col_variance'),
					kind: money,
					align: 'end'
				},
				{ field: 'net', label: t('commercial.col_net'), kind: money, align: 'end' }
			]}
		/>
	{/if}
{/snippet}

{#snippet salesOrdersTab()}
	<Table
		{ctx}
		of="contracts"
		key={`project:so:${record.id}`}
		where={{
			project_id: { eq: record.id },
			direction: { eq: 'upstream' },
			contract_type: { ne: 'variation_order' }
		}}
		order_by={{ updated_at: 'desc' }}
		toolbar={{
			title: t('commercial.tab_so'),
			actions:
				ctx.catalog?.commercial_documents?.create !== undefined
					? [
							{
								icon: 'lucide:file-plus-2',
								name: t('commercial.draft_claim'),
								description: t('commercial.draft_claim_desc'),
								run: () => ctx.run('generate_payment_claim', { project_id: record.id })
							}
						]
					: [],
			new: ctx.catalog?.contracts?.create
				? () => onCreateContract('upstream', 'main_contract')
				: false
		}}
		columns={[
			'contract_number',
			'title',
			'contract_type',
			'contact_id',
			'status',
			'contract_value',
			'signed_date'
		]}
	/>
{/snippet}

{#snippet purchaseOrdersTab()}
	<Table
		{ctx}
		of="contracts"
		key={`project:po:${record.id}`}
		where={{
			project_id: { eq: record.id },
			direction: { eq: 'downstream' },
			contract_type: { ne: 'variation_order' }
		}}
		order_by={{ updated_at: 'desc' }}
		toolbar={{
			title: t('commercial.tab_po'),
			new: ctx.catalog?.contracts?.create
				? () => onCreateContract('downstream', 'subcontract')
				: false
		}}
		columns={[
			'contract_number',
			'title',
			'contract_type',
			'trade_specialty',
			'contact_id',
			'status',
			'contract_value',
			'signed_date'
		]}
	/>
{/snippet}

{#snippet adhocCostsTab()}
	<Table
		{ctx}
		of="adhoc_costs"
		key={`project:adhoc:${record.id}`}
		where={{ project_id: { eq: record.id } }}
		order_by={{ updated_at: 'desc' }}
		toolbar={{
			title: t('commercial.tab_adhoc'),
			new: ctx.catalog?.adhoc_costs?.create ? onCreateAdhocCost : false
		}}
		columns={[
			'cost_number',
			'catalog_item_id',
			'title',
			'contact_id',
			'status',
			'qty',
			'unit',
			'unit_rate',
			'amount',
			'incurred_date'
		]}
	/>
{/snippet}

<Tabs
	level={2}
	tabs={[
		{
			name: 'overview',
			title: t('finance.overview'),
			icon: 'lucide:layout-dashboard',
			body: financeOverviewTab
		},
		{
			name: 'ledger',
			title: t('commercial.tab_cashflow_ledger'),
			icon: 'lucide:bar-chart-3',
			body: cashflowLedgerTab
		},
		{
			name: 'client_contracts',
			title: t('commercial.tab_so'),
			icon: 'lucide:arrow-down-left',
			body: salesOrdersTab
		},
		{
			name: 'subcontracts',
			title: t('commercial.tab_po'),
			icon: 'lucide:arrow-up-right',
			body: purchaseOrdersTab
		},
		{
			name: 'adhoc',
			title: t('commercial.tab_adhoc'),
			icon: 'lucide:receipt-text',
			body: adhocCostsTab
		}
	]}
/>
