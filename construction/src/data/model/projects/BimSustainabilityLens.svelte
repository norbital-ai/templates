<script lang="ts">
	import { watch } from '@norbital-ai/ui/behaviors';
	import type { Row } from '@norbital-ai/fuselage';
	import type { ModelPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import {
		toast,
		Badge,
		Button,
		EmptyState,
		Icon,
		SegmentedControl,
		type SegmentedOption,
		Spinner,
		Table
	} from '@norbital-ai/ui';
	import { Bound, Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import type { BimTakeoffLine } from '../../../service/bim_schema/+service.js';
	import {
		computeProjectCarbon,
		computeSiteEmissions
	} from '../../../service/commercial_analytics/+service.js';
	import { formatCarbon, toNumber } from '../../../service/decimal/+service.js';
	import { BCA_CARBON_BASELINES } from '../../../service/report_document/+service.js';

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
		ctx: ModelPageContext<'projects'>;
		record: Row<'projects'>;
		today: string;
		lines: readonly BimTakeoffLine[];
		focusedKey: string | null;
		onHighlight: (expressIds: readonly number[], label: string, key: string) => void;
		onCreateSustainabilityLog: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const createLogCtx = $derived(ctx.with({ create: ['sustainability_logs'] }));

	let subView = $state<SubView>('carbon');
	let reportOpen = $state(false);

	const adhocQuery = $derived(
		ctx.query.adhoc_costs({
			name: 'default',
			where: { project_id: { eq: record.id }, status: { ne: 'cancelled' } },
			aggregate: {
				by: [
					'status',
					'catalog_item_id.code',
					'catalog_item_id.name',
					'catalog_item_id.discipline',
					'catalog_item_id.unit',
					'catalog_item_id.carbon_factor'
				],
				sum: ['qty']
			}
		})
	);
	const siteQuery = $derived(
		ctx.query.sustainability_logs({
			name: 'default',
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
		})
	);

	const readError = $derived(adhocQuery.error ?? siteQuery.error ?? null);

	const carbon = $derived(
		adhocQuery.current
			? computeProjectCarbon({
					bim_assets: lines,
					adhoc_costs: adhocQuery.current.rows.map(({ key, sum }) => {
						const code = key['catalog_item_id.code'];
						const name = key['catalog_item_id.name'];
						const discipline = key['catalog_item_id.discipline'];
						const unit = key['catalog_item_id.unit'];
						const carbon_factor = key['catalog_item_id.carbon_factor'];
						return {
							status: key.status,
							qty: sum?.qty,
							item:
								code !== null && name !== null && discipline !== null && unit !== null
									? { code, name, discipline, unit, carbon_factor }
									: null
						};
					})
				})
			: null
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
		if (!siteQuery.current) return null;
		const sums = siteQuery.current.sum;
		const totals = computeSiteEmissions(sums ? [sums] : []);
		return {
			siteKg: totals.site_emissions_kg,
			diversionPct: totals.waste_diversion_pct
		};
	});

	const intensity = $derived.by(() => {
		const gfa = toNumber(record.gfa_m2);
		if (gfa <= 0 || carbon === null) return null;
		const totalKg = toNumber(carbon.total);
		const kgPerM2 = Math.round(totalKg / gfa);
		const baseline = record.building_typology
			? (BCA_CARBON_BASELINES[record.building_typology] ?? null)
			: null;
		return { kgPerM2, baseline };
	});

	const carbonRows = $derived(
		(carbon?.rows ?? []).map((r) => ({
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
		<span class="block truncate text-sm" title={row.raw.name}>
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
					<span class="text-metric">
						{carbon ? formatCarbon(carbon.total) : '—'}
					</span>
				</Stack>
				<Stack gap="none">
					<span class="text-meta">{t('sustainability.intensity_label')}</span>
					<Inline gap="xs" align="center">
						<span class="text-sm tabular-nums">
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
					<span class="text-sm tabular-nums">
						{siteMetrics ? formatCarbon(siteMetrics.siteKg) : '—'}
					</span>
				</Stack>
				<Stack gap="none">
					<span class="text-meta">{t('sustainability.waste_diverted')}</span>
					<span class="text-sm tabular-nums">
						{siteMetrics?.diversionPct != null ? `${siteMetrics.diversionPct}%` : '—'}
					</span>
				</Stack>
			</Grid>
		</Surface>

		{#if carbon === null}
			{@render modeControl()}
			{#if !readError}
				<Inline gap="sm" align="center" aria-busy="true">
					<Spinner />
					<span class="text-sm text-muted-foreground">{t('component.loading_summary')}</span>
				</Inline>
			{/if}
		{:else if carbonRows.length === 0}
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
					new: createLogCtx ? onCreateSustainabilityLog : false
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
	{#await import('./ReportPreviewDialog.svelte') then mod}
		<mod.default
			{ctx}
			kind="sustainability_report"
			projectId={record.id}
			{today}
			onClose={() => (reportOpen = false)}
		/>
	{/await}
{/if}
