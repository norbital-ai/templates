<script lang="ts">
	import type { Row } from '@norbital-ai/fuselage';
	import type { ModelPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		download_blob,
		EmptyState,
		FieldControl,
		Icon,
		Input,
		InputGroup,
		RowMenu,
		SegmentedControl,
		type SegmentedOption,
		Show,
		Table
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { buildTenderBoqCsv } from '../../../service/bim_organizer/+service.js';
	import { recomputeTakeoffLine } from '../../../service/bim_pricing/+service.js';
	import type { BimTakeoffLine } from '../../../service/bim_schema/+service.js';
	import { safeFilename } from './download.js';

	let {
		ctx,
		projectName,
		currency,
		lines,
		classifiedCount,
		totalAssetCount,
		unmatchedCount,
		subtotal,
		contingencyPct,
		contingencyAmount,
		totalEstimate,
		editable,
		locked = false,
		saving,
		focusedKey,
		onUpdateLines,
		onUpdateContingency,
		onHighlight,
		onViewUnmatched,
		onUnlock
	}: {
		ctx: ModelPageContext<'projects'>;
		projectName: string;
		currency: string;
		lines: readonly BimTakeoffLine[];
		classifiedCount: number;
		totalAssetCount: number;
		unmatchedCount: number;
		subtotal: string;
		contingencyPct: string;
		contingencyAmount: string;
		totalEstimate: string;
		editable: boolean;
		locked?: boolean;
		saving: boolean;
		focusedKey: string | null;
		onUpdateLines: (next: readonly BimTakeoffLine[]) => void;
		onUpdateContingency: (next: string) => void;
		onHighlight: (expressIds: readonly number[], label: string, key: string) => void;
		onViewUnmatched?: () => void;
		onUnlock?: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const uid = $props.id();
	const money = { kind: 'money', currency: 'currency' } as const;

	type DisciplineFilter = 'all' | Row<'item_matrix'>['discipline'];
	let disciplineFilter = $state<DisciplineFilter>('all');

	function shortDisciplineLabel(disc: DisciplineFilter): string {
		switch (disc) {
			case 'all':
				return t('timeline.filter_all');
			case 'architecture':
				return t('bim_bench.disc_architecture');
			case 'structural':
				return t('bim_bench.disc_structural');
			case 'mep':
				return t('bim_bench.disc_mep');
			case 'civil':
				return t('bim_bench.disc_civil');
			case 'preliminaries':
				return t('bim_bench.disc_preliminaries');
			case 'general':
				return t('bim_bench.disc_general');
		}
	}

	const disciplineOptions = $derived<readonly SegmentedOption<DisciplineFilter>[]>([
		{ value: 'all', label: shortDisciplineLabel('all') },
		...[...new Set(lines.map((r) => r.discipline))].sort().map((disc) => ({
			value: disc,
			label: shortDisciplineLabel(disc)
		}))
	]);

	type BoqTableRow = {
		readonly id: string;
		readonly _index: number;
		readonly raw: BimTakeoffLine;
		readonly classification: string;
		readonly measured_qty: string;
		readonly unit_rate: string;
		readonly amount: string;
		readonly currency: string;
	};

	const tableRows = $derived<readonly BoqTableRow[]>(
		lines
			.map((row, index) => ({ row, index }))
			.filter(({ row }) => disciplineFilter === 'all' || row.discipline === disciplineFilter)
			.map(({ row, index }) => ({
				id: `${row.asset_key}:${index}`,
				_index: index,
				raw: row,
				classification: row.classification,
				measured_qty: row.measured_qty,
				unit_rate: row.unit_rate,
				amount: row.amount,
				currency
			}))
	);

	function updateField(index: number, field: 'measured_qty' | 'unit_rate', value: string): void {
		if (!editable) return;
		onUpdateLines(
			lines.map((row, i) => (i === index ? recomputeTakeoffLine(row, { [field]: value }) : row))
		);
	}

	function exportBoqCsv(): void {
		const csv = buildTenderBoqCsv({
			projectName,
			currency,
			bimAssets: lines,
			bimSubtotal: subtotal,
			contingencyPct,
			contingencyAmount,
			totalEstimate
		});
		download_blob(csv, {
			name: `${safeFilename(projectName, 'project')}_BOQ.csv`,
			mime: 'text/csv;charset=utf-8'
		});
	}

	const inlineInputClass =
		'border-border/60 bg-surface-input/50 text-right font-mono text-xs hover:border-input focus:border-input focus:bg-background disabled:cursor-default disabled:border-transparent disabled:bg-transparent disabled:opacity-100';
</script>

{#snippet disciplineControl()}
	{#if disciplineOptions.length > 2}
		<SegmentedControl
			options={disciplineOptions}
			value={disciplineFilter}
			on_change={(next) => (disciplineFilter = next)}
			label={t('models.item_matrix.fields.discipline')}
		/>
	{/if}
{/snippet}

{#snippet itemCell({ row }: { row: BoqTableRow })}
	{@const line = row.raw}
	<div class="min-w-0">
		<span class="block truncate text-sm" title={line.classification}>
			{line.classification}
		</span>
		<span class="block truncate font-mono text-tiny leading-tight text-muted-foreground">
			{line.matrix_code ?? t('bim_costing.status_unmatched')} · {line.storey}
		</span>
	</div>
{/snippet}

{#snippet qtyCell({ row }: { row: BoqTableRow })}
	{@const line = row.raw}
	{#if editable}
		<Inline gap="xs" align="center" justify="end">
			<Input
				inputmode="decimal"
				aria-label={t('bim_costing.col_measured')}
				value={line.measured_qty}
				disabled={saving}
				class={inlineInputClass}
				oninput={(e) => updateField(row._index, 'measured_qty', e.currentTarget.value)}
			/>
			<span class="shrink-0 text-micro text-muted-foreground">{line.unit}</span>
		</Inline>
	{:else}
		<span class="font-mono text-xs tabular-nums">{`${line.measured_qty} ${line.unit}`}</span>
	{/if}
{/snippet}

{#snippet rateCell({ row }: { row: BoqTableRow })}
	{@const line = row.raw}
	{#if editable}
		<Input
			inputmode="decimal"
			aria-label={t('bim_costing.col_rate')}
			value={line.unit_rate}
			disabled={saving}
			class={inlineInputClass}
			oninput={(e) => updateField(row._index, 'unit_rate', e.currentTarget.value)}
		/>
	{:else}
		<span class="font-mono text-xs tabular-nums">{line.unit_rate}</span>
	{/if}
{/snippet}

{#snippet rowActions(row: BoqTableRow)}
	{@const ids = row.raw.sample_express_ids ?? []}
	{#if ids.length > 0}
		<RowMenu
			{ctx}
			actions={[
				{
					label: t('bim_review.inspect_3d'),
					run: () => onHighlight(ids, `${row.raw.classification} (${row.raw.storey})`, row.id)
				}
			]}
		/>
	{/if}
{/snippet}

<Stack gap="xs" size="fill">
	{#if locked}
		<Surface tone="subtle" padding="xs" radius="control">
			<Cluster align="center" justify="between" gap="xs">
				<Inline gap="xs" align="center">
					<Icon name="lucide:lock" class="size-3.5 shrink-0 text-muted-foreground" />
					<span class="min-w-0 truncate text-xs text-muted-foreground">
						{t('bim_costing.locked_hint')}
					</span>
				</Inline>
				{#if onUnlock}
					<Button variant="outline" onclick={onUnlock}>
						{t('bim_bench.unlock_estimate')}
					</Button>
				{/if}
			</Cluster>
		</Surface>
	{/if}

	<Surface tone="card" padding="sm" radius="control">
		<Stack gap="sm">
			<Grid as="dl" minimum="compact" gap="sm" data-metrics>
				<Stack gap="none">
					<dt class="text-meta">{t('bim_costing.coverage')}</dt>
					<dd>
						<Cluster gap="xs" align="center">
							<span class="text-sm tabular-nums">
								{`${classifiedCount} / ${totalAssetCount}`}
							</span>
							{#if unmatchedCount > 0}
								{#if onViewUnmatched}
									<Button variant="ghost" class="hit-expand h-6 px-1.5" onclick={onViewUnmatched}>
										<Badge variant="warning" class="text-tiny">
											{t('bim_costing.unmatched_badge', { count: unmatchedCount })}
										</Badge>
									</Button>
								{:else}
									<Badge variant="warning" class="text-tiny">
										{t('bim_costing.unmatched_badge', { count: unmatchedCount })}
									</Badge>
								{/if}
							{/if}
						</Cluster>
					</dd>
				</Stack>
				<Stack gap="none">
					<dt class="text-meta">{t('bim_costing.total_estimate')}</dt>
					<dd class="text-metric">
						<Show {ctx} kind={money} value={totalEstimate} row={{ currency }} />
					</dd>
				</Stack>
				<Stack gap="none">
					<dt class="text-meta">{t('bim_costing.bim_subtotal')}</dt>
					<dd class="text-sm tabular-nums">
						<Show {ctx} kind={money} value={subtotal} row={{ currency }} />
					</dd>
				</Stack>
				<Stack gap="none">
					<dt class="text-meta">
						{t('bim_costing.contingency')} ({contingencyPct}%)
					</dt>
					<dd class="text-sm tabular-nums">
						<Show {ctx} kind={money} value={contingencyAmount} row={{ currency }} />
					</dd>
				</Stack>
			</Grid>
			{#if editable}
				<FieldControl id={`${uid}-contingency`} label={t('bim_costing.contingency')}>
					<InputGroup suffix="%">
						<Input
							id={`${uid}-contingency`}
							value={contingencyPct}
							type="number"
							inputmode="decimal"
							step="any"
							min="0"
							disabled={saving}
							aria-label={t('bim_costing.contingency')}
							class="text-right font-mono text-xs"
							oninput={(e) => onUpdateContingency(e.currentTarget.value)}
						/>
					</InputGroup>
				</FieldControl>
			{/if}
		</Stack>
	</Surface>

	{#if lines.length === 0}
		<EmptyState
			variant="card"
			icon="file"
			title={t('bim_bench.lens_costing')}
			hint={t('bim_costing.empty_takeoff')}
		/>
	{:else}
		<Bound size="fill">
			<Table
				{ctx}
				of={tableRows}
				key="bim:bench-costing"
				on_open={(row) => {
					const ids = row.raw.sample_express_ids ?? [];
					if (ids.length > 0) {
						onHighlight(ids, `${row.raw.classification} (${row.raw.storey})`, row.id);
					}
				}}
				row_class={(row) => (focusedKey === row.id ? 'bg-accent/40 [&>td]:bg-accent' : undefined)}
				row_trailing={rowActions}
				toolbar={{
					title: false,
					description: false,
					actions:
						lines.length > 0
							? [
									{
										icon: 'lucide:download',
										name: t('bim_bench.export_boq_csv'),
										run: () => exportBoqCsv()
									}
								]
							: false,
					controls: disciplineControl,
					filter: false,
					select: false,
					export: false,
					new: false
				}}
				columns={[
					{
						field: 'classification',
						label: t('bim_costing.col_classification'),
						cell: itemCell
					},
					{
						field: 'measured_qty',
						label: t('priced_lines.col_qty'),
						width: 116,
						align: 'end',
						cell: qtyCell
					},
					{
						field: 'unit_rate',
						label: t('bim_costing.col_rate'),
						width: 116,
						align: 'end',
						cell: rateCell
					},
					{
						field: 'amount',
						label: t('bim_costing.col_amount'),
						kind: money,
						width: 156,
						align: 'end'
					}
				]}
			/>
		</Bound>
	{/if}
</Stack>
