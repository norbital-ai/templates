<script lang="ts">
	/**
	 * BIM Workbench — Costing lens (live downstream BOQ projection):
	 * Auto-updates whenever classifications change; supports discipline filtering, inline qty/rate
	 * editing, bulk +/- % rate adjustment, CSV export, and hover Eye to isolate elements in 3D.
	 */
	import type { Row } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		download_blob,
		EmptyState,
		Icon,
		Input,
		Show,
		Table,
		TabStrip
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import { BigDecimal } from 'effect';
	import { buildTenderBoqCsv } from '../../../services/bim/organizer.js';
	import type { BimTakeoffLine } from '../../../services/bim/schema.js';
	import {
		divSafe,
		formatTrimmed,
		HUNDRED,
		moneyStr,
		ONE,
		toDecimal,
		ZERO
	} from '../../../services/commercial/decimal.js';
	import { safeFilename } from '../../../services/ui/download.js';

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
		ctx: PageContext;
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

	const disciplineOptions = $derived([
		{ name: 'all' as const, title: shortDisciplineLabel('all') },
		...[...new Set(lines.map((r) => r.discipline))].sort().map((disc) => ({
			name: disc,
			title: shortDisciplineLabel(disc)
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

	function recomputeLine(
		row: BimTakeoffLine,
		patch: Partial<Pick<BimTakeoffLine, 'measured_qty' | 'unit_rate'>>
	): BimTakeoffLine {
		const nextMeasuredRaw = patch.measured_qty ?? row.measured_qty;
		const nextRateRaw = patch.unit_rate ?? row.unit_rate;
		const measured = BigDecimal.max(ZERO, toDecimal(nextMeasuredRaw));
		const waste = BigDecimal.max(ZERO, toDecimal(row.waste_factor_pct));
		const pricedQty = BigDecimal.multiply(measured, BigDecimal.sum(ONE, divSafe(waste, HUNDRED)));
		const rate = BigDecimal.max(ZERO, toDecimal(nextRateRaw));
		const amount = BigDecimal.scale(
			BigDecimal.round(BigDecimal.multiply(pricedQty, rate), {
				scale: 2,
				mode: 'half-from-zero'
			}),
			2
		);
		const carbon = BigDecimal.multiply(
			pricedQty,
			BigDecimal.max(ZERO, toDecimal(row.carbon_factor))
		);
		return {
			...row,
			measured_qty: nextMeasuredRaw,
			unit_rate: nextRateRaw,
			priced_qty: formatTrimmed(pricedQty, 3),
			amount: moneyStr(amount),
			carbon: formatTrimmed(carbon, 2),
			status: 'override' as const,
			match_method: 'override' as const
		};
	}

	function updateField(index: number, field: 'measured_qty' | 'unit_rate', value: string): void {
		if (!editable) return;
		onUpdateLines(
			lines.map((row, i) => (i === index ? recomputeLine(row, { [field]: value }) : row))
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
		'h-7 border-transparent bg-transparent text-right font-mono text-xs hover:border-input focus:border-input focus:bg-background disabled:cursor-default disabled:border-transparent disabled:bg-transparent disabled:opacity-100';
</script>

{#snippet disciplineControl()}
	{#if disciplineOptions.length > 2}
		<TabStrip
			items={disciplineOptions}
			value={disciplineFilter}
			on_value_change={(name) => {
				const next = disciplineOptions.find((option) => option.name === name)?.name;
				if (next !== undefined) disciplineFilter = next;
			}}
			label={t('models.item_matrix.fields.discipline')}
			level={3}
		/>
	{/if}
{/snippet}

{#snippet trailingTools()}
	<Button
		size="icon"
		variant="outline"
		disabled={lines.length === 0}
		aria-label={t('bim_bench.export_boq_csv')}
		hint={t('bim_bench.export_boq_csv')}
		onclick={exportBoqCsv}
	>
		<Icon name="lucide:download" class="size-3.5" />
	</Button>
{/snippet}

{#snippet itemCell({ row }: { row: BoqTableRow })}
	{@const line = row.raw}
	<div class="min-w-0">
		<span class="block truncate text-label text-foreground" title={line.classification}>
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
	{@const active = focusedKey === row.id}
	<div class="flex items-center px-1">
		<Button
			size="icon"
			variant={active ? 'secondary' : 'ghost'}
			class="size-7"
			disabled={ids.length === 0}
			aria-label={t('bim_review.inspect_3d')}
			hint={t('bim_review.inspect_3d')}
			onclick={(e) => {
				e.stopPropagation();
				onHighlight(ids, `${row.raw.classification} (${row.raw.storey})`, row.id);
			}}
		>
			<Icon name="lucide:eye" class="size-3.5" />
		</Button>
	</div>
{/snippet}

<Stack gap="xs" size="fill">
	{#if locked}
		<Surface tone="subtle" padding="xs" radius="control">
			<Cluster align="center" justify="between" gap="xs">
				<Inline gap="xs" align="center" class="min-w-0">
					<Icon name="lucide:lock" class="size-3.5 shrink-0 text-muted-foreground" />
					<span class="min-w-0 truncate text-xs text-muted-foreground">
						{t('bim_costing.locked_hint')}
					</span>
				</Inline>
				{#if onUnlock}
					<Button variant="outline" class="h-6 px-2 text-micro" onclick={onUnlock}>
						{t('bim_bench.unlock_estimate')}
					</Button>
				{/if}
			</Cluster>
		</Surface>
	{/if}

	<Surface tone="card" padding="sm" radius="control">
		<Grid tracks="repeat(2, minmax(0, 1fr))" gap="sm">
			<Stack gap="none">
				<span class="text-meta">{t('bim_costing.coverage')}</span>
				<Inline gap="xs" align="center">
					<span class="text-label font-mono tabular-nums text-foreground">
						{`${classifiedCount} / ${totalAssetCount}`}
					</span>
					{#if unmatchedCount > 0}
						{#if onViewUnmatched}
							<button type="button" class="cursor-pointer" onclick={onViewUnmatched}>
								<Badge variant="warning" class="text-tiny">
									{t('bim_costing.unmatched_badge', { count: unmatchedCount })}
								</Badge>
							</button>
						{:else}
							<Badge variant="warning" class="text-tiny">
								{t('bim_costing.unmatched_badge', { count: unmatchedCount })}
							</Badge>
						{/if}
					{/if}
				</Inline>
			</Stack>
			<Stack gap="none">
				<span class="text-meta">{t('bim_costing.total_estimate')}</span>
				<span class="text-metric tabular-nums text-foreground">
					<Show {ctx} kind={money} value={totalEstimate} row={{ currency }} />
				</span>
			</Stack>
			<Stack gap="none">
				<span class="text-meta">{t('bim_costing.bim_subtotal')}</span>
				<span class="text-label tabular-nums text-foreground">
					<Show {ctx} kind={money} value={subtotal} row={{ currency }} />
				</span>
			</Stack>
			<Stack gap="none">
				<Inline gap="xs" align="center">
					<span class="text-meta">{t('bim_costing.contingency')}</span>
					{#if editable}
						<div class="w-14">
							<Input
								value={contingencyPct}
								type="number"
								disabled={saving}
								aria-label={t('bim_costing.contingency')}
								class="px-1 text-right font-mono text-micro"
								oninput={(e) => onUpdateContingency(e.currentTarget.value)}
							/>
						</div>
						<span class="text-micro text-muted-foreground">%</span>
					{:else}
						<span class="font-mono text-micro text-muted-foreground">{contingencyPct}%</span>
					{/if}
				</Inline>
				<span class="text-label tabular-nums text-foreground">
					<Show {ctx} kind={money} value={contingencyAmount} row={{ currency }} />
				</span>
			</Stack>
		</Grid>
	</Surface>

	{#if lines.length === 0}
		<EmptyState
			variant="card"
			icon="file"
			title={t('bim_bench.lens_costing')}
			hint={t('bim_costing.empty_takeoff')}
		/>
	{:else}
		{@render disciplineControl()}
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
					actions: false,
					filter: false,
					trailing: trailingTools,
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
						width: 80,
						align: 'end',
						cell: qtyCell
					},
					{
						field: 'unit_rate',
						label: t('bim_costing.col_rate'),
						width: 112,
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
