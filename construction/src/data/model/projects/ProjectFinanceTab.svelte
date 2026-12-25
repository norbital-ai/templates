<script lang="ts">
	/**
	 * Project Hub → Finance tab: Overview KPIs & cashflow chart, Catalog Cashflow Ledger,
	 * Client Contracts, Subcontracts, Commercial Documents, and Ad-hoc Costs.
	 */
	import type { Row, Where } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Popover,
		Alert,
		Badge,
		Button,
		Chart,
		Icon,
		label,
		SegmentedControl,
		type SegmentedOption,
		Show,
		Spinner,
		sum_money,
		Surface,
		Table,
		Tabs
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Grid, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { BigDecimal } from 'effect';
	import { computeCatalogCashflowBreakdown, STANDING } from '../../../lib/commercial/analytics.js';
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
	import { billsRead, negativeCreditsRead, projectCashflow } from './cashflow.js';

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

	type DocFilter = 'all' | 'variance' | 'pending';
	let activeTab = $state('overview');
	let docFilter = $state<DocFilter>('all');

	const IN_FORCE = ['active', 'completed'] as const;
	// Every figure is a SQL aggregate over the project's whole history, never a page of rows.
	const contractSumQuery = $derived(
		ctx.query.contracts({
			name: 'default',
			where: { project_id: { eq: record.id }, status: { in: [...IN_FORCE] } },
			aggregate: { by: ['direction'], sum: ['contract_value'] }
		})
	);
	const progressQuery = $derived(
		ctx.query.tasks({
			name: 'default',
			where: { project_id: { eq: record.id }, status: { ne: 'cancelled' } },
			aggregate: { avg: ['progress_pct'] }
		})
	);
	const billsQuery = $derived(ctx.query.commercial_documents(billsRead(record.id)));
	const negativeCreditQuery = $derived(
		ctx.query.commercial_documents(negativeCreditsRead(record.id))
	);
	/** Project-wide 3-way match variance count so exceptions surface without opening each contract. */
	const varianceCountQuery = $derived(
		ctx.query.commercial_documents({
			name: 'default',
			where: {
				project_id: { eq: record.id },
				match_status: { eq: 'variance' },
				status: { ne: 'cancelled' }
			},
			aggregate: { count: true }
		})
	);
	const varianceCount = $derived(varianceCountQuery.current?.count ?? 0);
	const docFilterOptions = $derived<readonly SegmentedOption<DocFilter>[]>([
		{ value: 'all', label: t('timeline.filter_all') },
		{
			value: 'variance',
			label: t('commercial.filter_variance'),
			...(varianceCount > 0 ? { count: varianceCount } : {})
		},
		{ value: 'pending', label: t('commercial.filter_pending') }
	]);
	const documentsWhere = $derived.by((): Where<'commercial_documents'> => {
		if (docFilter === 'variance') {
			return {
				project_id: { eq: record.id },
				match_status: { eq: 'variance' },
				status: { ne: 'cancelled' }
			};
		}
		if (docFilter === 'pending') {
			return {
				project_id: { eq: record.id },
				status: { in: ['draft', 'issued', 'disputed'] }
			};
		}
		return { project_id: { eq: record.id } };
	});
	// The catalog ledger reads priced lines (JSON), which no aggregate can sum: every row in scope, unpaged, so a
	// project past the read cap fails loudly rather than dropping documents.
	const contractLinesQuery = $derived(
		ctx.query.contracts({
			name: 'ledger',
			where: { project_id: { eq: record.id }, status: { in: [...IN_FORCE] } }
		})
	);
	const documentLinesQuery = $derived(
		ctx.query.commercial_documents({
			name: 'ledger',
			where: { project_id: { eq: record.id }, status: { in: STANDING } }
		})
	);
	const adhocCostsQuery = $derived(
		ctx.query.adhoc_costs({
			name: 'default',
			where: { project_id: { eq: record.id }, status: { ne: 'cancelled' } },
			omit: ['project_id', 'contact_id']
		})
	);
	const takeoffQuery = $derived(
		ctx.query.cost_estimates({
			name: 'takeoff',
			where: { project_id: { eq: record.id } },
			limit: 1
		})
	);
	const ledgerError = $derived(
		contractLinesQuery.error ??
			documentLinesQuery.error ??
			adhocCostsQuery.error ??
			takeoffQuery.error
	);

	const overview = $derived.by(() => {
		const contracts = contractSumQuery.current;
		const progress = progressQuery.current;
		const bills = billsQuery.current;
		const negative = negativeCreditQuery.current;
		if (!contracts || !progress || !bills || !negative) return null;
		const contractSum = (direction: Row<'contracts'>['direction']) =>
			toDecimal(contracts.rows.find((r) => r.key.direction === direction)?.sum?.contract_value);
		const revised = contractSum('upstream');
		const downstream = contractSum('downstream');
		const marginPct = BigDecimal.isPositive(revised)
			? BigDecimal.multiply(divSafe(BigDecimal.subtract(revised, downstream), revised), HUNDRED)
			: ZERO;

		const cash = projectCashflow(bills.rows, negative.rows, today);
		return {
			revised_contract_sum: moneyStr(revised),
			committed_downstream: moneyStr(downstream),
			projected_margin_pct: formatTrimmed(marginPct, 1),
			overall_progress_pct: formatTrimmed(clampPct(toDecimal(progress.avg?.progress_pct)), 1),
			net_projected_cashflow: cash.net,
			months: cash.months.map(({ month, inflow, outflow }) => ({
				month,
				[t('cashflow.series_in')]: toNumber(inflow),
				[t('cashflow.series_out')]: toNumber(outflow)
			}))
		};
	});
	const overviewError = $derived(
		contractSumQuery.error ?? progressQuery.error ?? billsQuery.error ?? negativeCreditQuery.error
	);
	const ledger = $derived.by(() => {
		const contracts = contractLinesQuery.current;
		const documents = documentLinesQuery.current;
		const adhoc = adhocCostsQuery.current;
		const takeoff = takeoffQuery.current;
		return contracts && documents && adhoc && takeoff
			? { contracts, documents, adhoc, takeoff }
			: null;
	});
	const catalogLedgerRows = $derived.by(() => {
		if (!ledger) return [];
		const est = ledger.takeoff.rows[0];
		const bimAssets = est && est.status !== 'void' ? (est.bim_assets ?? []) : [];
		const breakdown = computeCatalogCashflowBreakdown({
			bim_assets: bimAssets,
			adhoc_costs: ledger.adhoc.rows.map((c) => ({
				status: c.status,
				catalog_code: c.catalog_item_id?.code ?? null,
				catalog_name: c.catalog_item_id?.name ?? null,
				title: c.title,
				unit: c.unit,
				amount: c.amount
			})),
			contracts: ledger.contracts.rows,
			documents: ledger.documents.rows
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
	let varianceOpen = $state(false);
</script>

{#snippet financeOverviewTab()}
	<Scroll name={t('finance.overview')} size="fill" inset>
		<Stack gap="md">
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
									<span class="text-metric">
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
									<span class="text-metric">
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
									<span class="text-metric">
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
									<span class="text-metric">
										{t('commercial.margin_pct_value', { pct: overview.projected_margin_pct })}
									</span>
								</Stack>
							{/if}
							{#if toNumber(overview.overall_progress_pct) !== 0}
								<Stack gap="xs">
									<Inline gap="xs" align="center" class="min-h-5">
										<span class="text-meta">{t('commercial.overall_progress')}</span>
									</Inline>
									<span class="text-metric">{overview.overall_progress_pct}%</span>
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
		</Stack>
	</Scroll>
{/snippet}

{#snippet cashflowLedgerTab()}
	{#if ledgerError}
		<Bound size="content" inset>
			<Alert.Root variant="destructive">
				<Alert.Title>{ledgerError.message}</Alert.Title>
			</Alert.Root>
		</Bound>
	{:else if ledger === null}
		<Bound size="content" inset>
			<Inline gap="sm" align="center" aria-busy="true">
				<Spinner />
				<span class="text-sm text-muted-foreground">{t('component.loading_summary')}</span>
			</Inline>
		</Bound>
	{:else}
		<Table
			{ctx}
			of={catalogLedgerRows}
			key={`project:cashflow-ledger:${record.id}`}
			selection_matrix_aggregation={{
				so_value: sum_money(t('commercial.col_so')),
				estimated_budget: sum_money(t('commercial.col_budget')),
				po_committed: sum_money(t('commercial.col_po')),
				delivered_value: sum_money(t('commercial.col_delivered')),
				invoiced_outflow: sum_money(t('commercial.col_invoiced')),
				paid_outflow: sum_money(t('commercial.col_paid')),
				budget_variance: sum_money(t('commercial.col_variance')),
				net: sum_money(t('commercial.col_net'))
			}}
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
		selection_matrix_aggregation={{
			contract_value: sum_money(label(ctx, 'contracts', 'contract_value'))
		}}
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
		selection_matrix_aggregation={{
			contract_value: sum_money(label(ctx, 'contracts', 'contract_value'))
		}}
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

{#snippet docFilterControl()}
	<SegmentedControl
		options={docFilterOptions}
		value={docFilter}
		on_change={(next) => (docFilter = next)}
		label={t('commercial.tab_documents')}
	/>
{/snippet}

{#snippet commercialDocumentsTab()}
	<Table
		{ctx}
		of="commercial_documents"
		key={`project:commercial-docs:${record.id}:${docFilter}`}
		selection_matrix_aggregation={{
			total_amount: sum_money(label(ctx, 'commercial_documents', 'total_amount'))
		}}
		where={documentsWhere}
		order_by={{ issue_date: 'desc' }}
		toolbar={{
			title: t('commercial.tab_documents'),
			description: t('commercial.documents_description'),
			controls: docFilterControl,
			new: false
		}}
		columns={[
			'document_number',
			'doc_type',
			'contract_id',
			'contact_id',
			'external_reference',
			'status',
			'match_status',
			'match_notes',
			'total_amount',
			'due_date'
		]}
	/>
{/snippet}

{#snippet adhocCostsTab()}
	<Table
		{ctx}
		of="adhoc_costs"
		key={`project:adhoc:${record.id}`}
		selection_matrix_aggregation={{ amount: sum_money(label(ctx, 'adhoc_costs', 'amount')) }}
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

{#snippet varianceAlert()}<span
		class="inline-flex size-8 shrink-0 pointer-coarse:size-9"
		aria-live="polite"
	>
		{#if varianceCount > 0}
			<Popover.Root bind:open={varianceOpen}>
				<Popover.Trigger
					class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent text-tone-warning-text"
					aria-label={t('commercial.variance_alert_title', { count: varianceCount })}
					title={t('commercial.variance_alert_title', { count: varianceCount })}
				>
					<Icon name="lucide:triangle-alert" class="size-4" />
				</Popover.Trigger>
				<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
					<Alert.Root variant="warning">
						<Cluster align="center" justify="between" gap="sm">
							<Stack gap="none" class="min-w-0">
								<Alert.Title>
									{t('commercial.variance_alert_title', { count: varianceCount })}
								</Alert.Title>
								<Alert.Description>
									{t('commercial.variance_alert_desc')}
								</Alert.Description>
							</Stack>
							<Button
								variant="outline"
								onclick={() => {
									varianceOpen = false;
									docFilter = 'variance';
									activeTab = 'documents';
								}}
							>
								<Icon name="lucide:alert-triangle" class="size-3.5" />
								{t('commercial.review_variances')}
							</Button>
						</Cluster>
					</Alert.Root>
				</Popover.Content>
			</Popover.Root>
		{/if}
	</span>{/snippet}
<Tabs
	trailing={varianceAlert}
	level={2}
	bind:value={activeTab}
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
			name: 'documents',
			title: t('commercial.tab_documents'),
			icon: 'lucide:file-check-2',
			...(varianceCount > 0 ? { count: varianceCount } : {}),
			body: commercialDocumentsTab
		},
		{
			name: 'adhoc',
			title: t('commercial.tab_adhoc'),
			icon: 'lucide:receipt-text',
			body: adhocCostsTab
		}
	]}
/>
