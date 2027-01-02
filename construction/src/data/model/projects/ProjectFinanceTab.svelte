<script lang="ts">
	import type { Row } from '@norbital-ai/fuselage';
	import { everyPage, type ModelPageContext, type PageContext } from '@norbital-ai/fuselage/page';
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
	import { mulDecimal, subDecimal } from '@norbital-ai/fuselage/pure';
	import { computeCatalogCashflowBreakdown } from '../../../service/commercial_analytics/+service.js';
	import {
		clampPct,
		divSafe,
		formatTrimmed,
		HUNDRED,
		isPositiveDecimal,
		moneyStr,
		toDecimal,
		toNumber,
		ZERO
	} from '../../../service/decimal/+service.js';
	import {
		adhocLedgerCosts,
		adhocTotalsRead,
		billsRead,
		contractLinesRead,
		documentLinesRead,
		IN_FORCE,
		negativeCreditsRead,
		projectCashflow
	} from '../../../service/project_cashflow/+service.js';

	let {
		ctx,
		record,
		today,
		onCreateContract,
		onCreateAdhocCost
	}: {
		ctx: ModelPageContext<'projects'>;
		record: Row<'projects'>;
		today: string;
		onCreateContract: (
			direction: 'upstream' | 'downstream',
			contract_type: 'main_contract' | 'subcontract'
		) => void;
		onCreateAdhocCost: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const claimCtx = $derived(ctx.with({ run: ['generate_payment_claim'] }));
	const createContractCtx = $derived(ctx.with({ create: ['contracts'] }));
	const createAdhocCtx = $derived(ctx.with({ create: ['adhoc_costs'] }));
	const money = { kind: 'money', currency: 'currency' } as const;

	type DocFilter = 'all' | 'variance' | 'pending';
	type ContractDirectionLens = 'all' | 'upstream' | 'downstream';
	let activeTab = $state('overview');
	let docFilter = $state<DocFilter>('all');
	let contractDirection = $state<ContractDirectionLens>('all');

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
	const documentsWhere = $derived.by(() => {
		if (docFilter === 'variance') {
			return {
				project_id: { eq: record.id },
				match_status: { eq: 'variance' as const },
				status: { ne: 'cancelled' as const }
			};
		}
		if (docFilter === 'pending') {
			return {
				project_id: { eq: record.id },
				status: { in: ['draft', 'issued', 'verified', 'disputed'] as const }
			};
		}
		return { project_id: { eq: record.id } };
	});

	const contractDirectionOptions = $derived<readonly SegmentedOption<ContractDirectionLens>[]>([
		{ value: 'all', label: t('commercial.direction_all') },
		{
			value: 'upstream',
			label: t('commercial.direction_client'),
			icon: 'lucide:arrow-down-left'
		},
		{
			value: 'downstream',
			label: t('commercial.direction_subcontract'),
			icon: 'lucide:arrow-up-right'
		}
	]);
	const contractsWhere = $derived.by(() => {
		const base = {
			project_id: { eq: record.id },
			contract_type: { ne: 'variation_order' as const }
		};
		return contractDirection === 'all' ? base : { ...base, direction: { eq: contractDirection } };
	});

	const contractLinesQuery = $derived(
		activeTab === 'ledger'
			? everyPage((after) => ctx.query.contracts(contractLinesRead(record.id, after)))
			: null
	);
	const documentLinesQuery = $derived(
		activeTab === 'ledger'
			? everyPage((after) => ctx.query.commercial_documents(documentLinesRead(record.id, after)))
			: null
	);
	const adhocTotalsQuery = $derived(
		activeTab === 'ledger' ? ctx.query.adhoc_costs(adhocTotalsRead(record.id)) : null
	);
	const takeoffQuery = $derived(
		activeTab === 'ledger'
			? ctx.query.cost_estimates({
					name: 'takeoff',
					where: { project_id: { eq: record.id } },
					limit: 1
				})
			: null
	);
	const ledgerError = $derived(
		contractLinesQuery?.error ??
			documentLinesQuery?.error ??
			adhocTotalsQuery?.error ??
			takeoffQuery?.error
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
		const marginPct = isPositiveDecimal(revised)
			? mulDecimal(divSafe(subDecimal(revised, downstream), revised), HUNDRED)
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
		const contracts = contractLinesQuery?.current;
		const documents = documentLinesQuery?.current;
		const adhoc = adhocTotalsQuery?.current;
		const takeoff = takeoffQuery?.current;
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
			adhoc_costs: adhocLedgerCosts(ledger.adhoc.rows, t('priced_lines.badge_catalog')),
			contracts: ledger.contracts,
			documents: ledger.documents
		});
		return breakdown.rows.map((r) => ({
			...r,
			id: r.code,
			source_label:
				r.source === 'adhoc_catalog'
					? t('priced_lines.badge_catalog')
					: r.source === 'unallocated'
						? t('priced_lines.badge_unallocated')
						: t('priced_lines.badge_bim'),
			currency: record.currency ?? 'SGD'
		}));
	});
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
					{:else}
						<Grid as="dl" minimum="compact" gap="md" data-metrics>
							<Stack gap="xs">
								<dt>
									<Inline gap="xs" align="center">
										<Badge variant="success">{t('cashflow.side_in')}</Badge>
										<span class="text-meta">{t('commercial.revised_contract_sum')}</span>
									</Inline>
								</dt>
								<dd class="text-metric">
									<Show
										{ctx}
										kind={money}
										value={overview.revised_contract_sum}
										row={{ currency: record.currency }}
									/>
								</dd>
							</Stack>
							<Stack gap="xs">
								<dt>
									<Inline gap="xs" align="center">
										<Badge variant="warning">{t('cashflow.side_out')}</Badge>
										<span class="text-meta">{t('commercial.committed_subcon')}</span>
									</Inline>
								</dt>
								<dd class="text-metric">
									<Show
										{ctx}
										kind={money}
										value={overview.committed_downstream}
										row={{ currency: record.currency }}
									/>
								</dd>
							</Stack>
							<Stack gap="xs">
								<dt>
									<Inline gap="xs" align="center">
										<Badge variant="outline">{t('cashflow.side_net')}</Badge>
										<span class="text-meta">{t('cashflow.net_projected')}</span>
									</Inline>
								</dt>
								<dd class="text-metric">
									<Show
										{ctx}
										kind={money}
										value={overview.net_projected_cashflow}
										row={{ currency: record.currency }}
									/>
								</dd>
							</Stack>
							<Stack gap="xs">
								<dt>
									<Inline gap="xs" align="center">
										<Badge variant="outline">{t('cashflow.side_net')}</Badge>
										<span class="text-meta">{t('commercial.projected_margin')}</span>
									</Inline>
								</dt>
								<dd class="text-metric">
									{t('commercial.margin_pct_value', { pct: overview.projected_margin_pct })}
								</dd>
							</Stack>
							<Stack gap="xs">
								<dt>
									<Inline gap="xs" align="center">
										<span class="text-meta">{t('commercial.overall_progress')}</span>
									</Inline>
								</dt>
								<dd class="text-metric">{overview.overall_progress_pct}%</dd>
							</Stack>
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

{#snippet contractDirectionControl()}
	<SegmentedControl
		options={contractDirectionOptions}
		value={contractDirection}
		on_change={(next) => (contractDirection = next)}
		label={t('commercial.tab_contracts')}
	/>
{/snippet}

{#snippet contractsTab()}
	<Table
		{ctx}
		of="contracts"
		key={`project:contracts:${record.id}:${contractDirection}`}
		selection_matrix_aggregation={{
			contract_value: sum_money(label(ctx, 'contracts', 'contract_value'))
		}}
		where={contractsWhere}
		order_by={{ updated_at: 'desc' }}
		toolbar={{
			title: t('commercial.tab_contracts'),
			controls: contractDirectionControl,
			actions:
				claimCtx !== null && contractDirection !== 'downstream'
					? [
							{
								icon: 'lucide:file-plus-2',
								name: t('commercial.draft_claim'),
								description: t('commercial.draft_claim_desc'),
								run: () => claimCtx.run('generate_payment_claim', { project_id: record.id })
							}
						]
					: [],
			new: createContractCtx
				? () =>
						contractDirection === 'upstream'
							? onCreateContract('upstream', 'main_contract')
							: onCreateContract('downstream', 'subcontract')
				: false
		}}
		columns={[
			'contract_number',
			'title',
			'direction',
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
			new: createAdhocCtx ? onCreateAdhocCost : false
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
							<div class="min-w-0">
								<Stack gap="none">
									<Alert.Title>
										{t('commercial.variance_alert_title', { count: varianceCount })}
									</Alert.Title>
									<Alert.Description>
										{t('commercial.variance_alert_desc')}
									</Alert.Description>
								</Stack>
							</div>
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
			name: 'contracts',
			title: t('commercial.tab_contracts'),
			icon: 'lucide:file-signature',
			body: contractsTab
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
