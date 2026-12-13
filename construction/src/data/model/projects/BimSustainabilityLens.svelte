<script lang="ts">
	/**
	 * BIM Workbench — Sustainability lens (downstream embodied carbon + site environmental logs):
	 * Embodied carbon updates automatically from live BIM classifications; hover Eye highlights
	 * each material/item's elements directly in the persistent 3D model.
	 */
	import { watch } from '@norbital-ai/ui/behaviors';
	import type { Row } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		toast,
		Badge,
		Button,
		EmptyState,
		Icon,
		SegmentedControl,
		type SegmentedOption,
		Table
	} from '@norbital-ai/ui';
	import { Bound, Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import type { BimTakeoffLine } from '../../../lib/bim/schema.js';
	import { computeProjectCarbon } from '../../../lib/commercial/analytics.js';
	import { formatCarbon, toNumber } from '../../../lib/commercial/decimal.js';
	import { BCA_CARBON_BASELINES } from '../../../lib/reports/report-document.js';
	import ReportPreviewDialog from './ReportPreviewDialog.svelte';

	type SubView = 'carbon' | 'logs';

	let {
		ctx,
		record,
		today,
		lines,
		focusedKey,
		onHighlight,
		onCreateSustainabilityLog
	}: {
		ctx: PageContext;
		record: Row<'projects'>;
		today: string;
		lines: readonly BimTakeoffLine[];
		focusedKey: string | null;
		onHighlight: (expressIds: readonly number[], label: string, key: string) => void;
		onCreateSustainabilityLog: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const canCreateLog = $derived(ctx.catalog?.sustainability_logs?.create !== undefined);

	let subView = $state<SubView>('carbon');
	let reportOpen = $state(false);

	// The project's whole scope, unpaged: a project past the read cap fails loudly rather than dropping rows.
	const dataQuery = $derived(
		ctx.query({
			adhoc_costs: {
				where: { project_id: { eq: record.id }, status: { ne: 'cancelled' } },
				fields: ['status', 'qty', 'catalog_item_id']
			},
			sustainability_logs: {
				where: { project_id: { eq: record.id } },
				aggregate: {
					sum: [
						'electricity_kwh',
						'diesel_litres',
						'transport_tco2e',
						'waste_generated_t',
						'waste_diverted_t'
					]
				}
			}
		})
	);
	/** Only the catalogue items the project's ad-hoc costs name, for their carbon factors. */
	const adhocItemIds = $derived([
		...new Set((dataQuery.current?.adhoc_costs.rows ?? []).map((c) => c.catalog_item_id))
	]);
	const adhocItemsQuery = $derived(
		adhocItemIds.length === 0
			? null
			: ctx.query({
					item_matrix: {
						where: { id: { in: adhocItemIds } },
						fields: ['code', 'name', 'discipline', 'unit', 'carbon_factor']
					}
				})
	);

	const readError = $derived(dataQuery.error ?? adhocItemsQuery?.error ?? null);

	const adhocItemById = $derived(
		new Map(
			(adhocItemsQuery?.current?.item_matrix.rows ?? []).map((item) => [item.id, item] as const)
		)
	);

	const carbon = $derived(
		computeProjectCarbon({
			bim_assets: lines,
			adhoc_costs: (dataQuery.current?.adhoc_costs.rows ?? []).map((c) => ({
				status: c.status,
				qty: c.qty,
				item: adhocItemById.get(c.catalog_item_id) ?? null
			}))
		})
	);

	const expressIdsByCode = $derived.by(() => {
		const map = new Map<string, number[]>();
		for (const line of lines) {
			if (!line.matrix_code || !line.sample_express_ids?.length) continue;
			const list = map.get(line.matrix_code) ?? [];
			for (const id of line.sample_express_ids) {
				if (list.length >= 120) break;
				if (!list.includes(id)) list.push(id);
			}
			map.set(line.matrix_code, list);
		}
		return map;
	});

	const siteMetrics = $derived.by(() => {
		const sums = dataQuery.current?.sustainability_logs.sum;
		const elec = toNumber(sums?.electricity_kwh);
		const diesel = toNumber(sums?.diesel_litres);
		const haulageT = toNumber(sums?.transport_tco2e);
		const wasteGen = toNumber(sums?.waste_generated_t);
		const wasteDiv = toNumber(sums?.waste_diverted_t);
		const siteKg = elec * 0.4057 + diesel * 2.68 + haulageT * 1000;
		const diversionPct = wasteGen > 0 ? Math.round((wasteDiv / wasteGen) * 1000) / 10 : null;
		return { siteKg, diversionPct };
	});

	const intensity = $derived.by(() => {
		const gfa = toNumber(record.gfa_m2);
		if (gfa <= 0) return null;
		const totalKg = toNumber(carbon.total);
		const kgPerM2 = Math.round(totalKg / gfa);
		const baseline = record.building_typology
			? (BCA_CARBON_BASELINES[record.building_typology] ?? null)
			: null;
		return { kgPerM2, baseline };
	});

	const carbonRows = $derived(
		carbon.rows.map((r) => ({
			id: r.code,
			item: `${r.code} · ${r.name}`,
			quantity: `${r.quantity} ${r.unit}`,
			carbon: formatCarbon(r.carbon),
			raw: r,
			express_ids: expressIdsByCode.get(r.code) ?? []
		}))
	);

	type CarbonTableRow = (typeof carbonRows)[number];
	const modeOptions = $derived<readonly SegmentedOption<SubView>[]>([
		{ value: 'carbon', label: t('bim_bench.sub_carbon'), icon: 'lucide:leaf' },
		{ value: 'logs', label: t('bim_bench.sub_logs'), icon: 'lucide:clipboard-list' }
	]);
	watch(
		() => (subView === 'carbon' ? readError?.message : undefined),
		(message) => {
			if (!message) return;
			const id = toast.error(message);
			return () => toast.dismiss(id);
		}
	);
</script>

{#snippet modeControl()}
	<SegmentedControl
		options={modeOptions}
		value={subView}
		on_change={(next) => (subView = next)}
		label={t('bim_bench.lens_sustainability')}
	/>
{/snippet}

{#snippet trailingTools()}
	<Button
		size="icon"
		variant="outline"
		aria-label={t('reports.export_pdf')}
		hint={t('reports.export_pdf')}
		onclick={() => (reportOpen = true)}
	>
		<Icon name="lucide:file-text" class="size-3.5" />
	</Button>
{/snippet}

{#snippet itemCell({ row }: { row: CarbonTableRow })}
	<div class="min-w-0">
		<span class="block truncate text-label text-foreground" title={row.raw.name}>
			{row.raw.name}
		</span>
		<span class="block truncate font-mono text-tiny leading-tight text-muted-foreground">
			{row.raw.code} · {row.quantity}
		</span>
	</div>
{/snippet}

{#snippet rowActions(row: CarbonTableRow)}
	{@const active = focusedKey === row.id}
	<div class="flex items-center px-1">
		<Button
			size="icon"
			variant={active ? 'secondary' : 'ghost'}
			class="size-7"
			disabled={row.express_ids.length === 0}
			aria-label={t('bim_review.inspect_3d')}
			hint={t('bim_review.inspect_3d')}
			onclick={(e) => {
				e.stopPropagation();
				onHighlight(row.express_ids, `${row.raw.code} · ${row.raw.name}`, row.id);
			}}
		>
			<Icon name="lucide:eye" class="size-3.5" />
		</Button>
	</div>
{/snippet}

<Stack gap="xs" size="fill">
	{#if subView === 'carbon'}
		<Surface tone="card" padding="sm" radius="control">
			<Grid tracks="repeat(2, minmax(0, 1fr))" gap="sm">
				<Stack gap="none">
					<span class="text-meta">{t('sustainability.total')}</span>
					<span class="text-metric tabular-nums text-foreground">
						{formatCarbon(carbon.total)}
					</span>
				</Stack>
				<Stack gap="none">
					<span class="text-meta">{t('sustainability.intensity_label')}</span>
					<Inline gap="xs" align="center">
						<span class="text-label font-mono tabular-nums text-foreground">
							{intensity ? t('sustainability.intensity_value', { value: intensity.kgPerM2 }) : '—'}
						</span>
						{#if intensity?.baseline}
							<Badge
								variant={intensity.kgPerM2 <= intensity.baseline ? 'success' : 'warning'}
								class="text-tiny"
							>
								{`≤ ${intensity.baseline}`}
							</Badge>
						{/if}
					</Inline>
				</Stack>
				<Stack gap="none">
					<span class="text-meta">{t('sustainability.site_emissions')}</span>
					<span class="text-label font-mono tabular-nums text-foreground">
						{formatCarbon(siteMetrics.siteKg.toFixed(2))}
					</span>
				</Stack>
				<Stack gap="none">
					<span class="text-meta">{t('sustainability.waste_diverted')}</span>
					<span class="text-label font-mono tabular-nums text-foreground">
						{siteMetrics.diversionPct != null ? `${siteMetrics.diversionPct}%` : '—'}
					</span>
				</Stack>
			</Grid>
		</Surface>

		{#if carbonRows.length === 0}
			{@render modeControl()}
			<EmptyState
				variant="card"
				icon="file"
				title={t('bim_bench.sub_carbon')}
				hint={t('sustainability.empty')}
			/>
		{:else}
			<Bound size="fill">
				<Table
					{ctx}
					of={carbonRows}
					key="bim:bench-carbon"
					on_open={(row) => {
						if (row.express_ids.length > 0) {
							onHighlight(row.express_ids, `${row.raw.code} · ${row.raw.name}`, row.id);
						}
					}}
					row_class={(row) => (focusedKey === row.id ? 'bg-accent/40 [&>td]:bg-accent' : undefined)}
					row_trailing={rowActions}
					toolbar={{
						title: false,
						description: false,
						actions: false,
						filter: false,
						controls: modeControl,
						trailing: trailingTools,
						select: false,
						export: false,
						new: false
					}}
					columns={[
						{ field: 'item', label: t('bim_costing.col_classification'), cell: itemCell },
						{ field: 'carbon', label: t('bim_bench.sub_carbon'), width: 120, align: 'end' }
					]}
				/>
			</Bound>
		{/if}
	{:else}
		<Bound size="fill">
			<Table
				{ctx}
				of="sustainability_logs"
				key={`project:sustainability-logs:${record.id}`}
				where={{ project_id: { eq: record.id } }}
				order_by={{ created_at: 'desc' }}
				toolbar={{
					title: false,
					description: false,
					actions: false,
					controls: modeControl,
					trailing: trailingTools,
					select: false,
					export: false,
					delete: false,
					new: canCreateLog ? onCreateSustainabilityLog : false
				}}
				columns={[
					{ field: 'reporting_period', width: 132 },
					{ field: 'electricity_kwh', width: 120 },
					{ field: 'diesel_litres', width: 110 },
					{ field: 'waste_diverted_t', width: 120 }
				]}
			/>
		</Bound>
	{/if}
</Stack>

{#if reportOpen}
	<ReportPreviewDialog
		{ctx}
		kind="sustainability_report"
		projectId={record.id}
		{today}
		onClose={() => (reportOpen = false)}
	/>
{/if}
