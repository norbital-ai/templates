<script lang="ts">
	import type { CustomFieldView } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Icon,
		Input,
		SegmentedControl,
		Table,
		type UiContext
	} from '@norbital-ai/ui';
	import { Bound, Inline, Stack } from '@norbital-ai/ui/layout';
	import { addDecimal, mulDecimal } from '@norbital-ai/fuselage/pure';
	import { recomputeTakeoffLine } from '../../../service/bim_pricing/+service.js';
	import {
		divSafe,
		HUNDRED,
		isPositiveDecimal,
		moneyStr,
		ONE,
		roundHalf,
		toDecimal
	} from '../../../service/decimal/+service.js';
	import type { BimTakeoffLine } from '../../../service/bim_schema/+service.js';

	let {
		view,
		ctx,
		fill = false
	}: {
		view: CustomFieldView<'bim_takeoff'>;
		ctx: UiContext & Partial<Pick<PageContext, 't' | 'query'>>;
		fill?: boolean;
	} = $props();

	const t = (
		key: Parameters<PageContext['t']>[0],
		vars?: Record<string, string | number>
	): string => {
		if (!ctx.t) return key;
		return vars ? ctx.t(key, vars) : ctx.t(key);
	};

	const hasShell = $derived(ctx.query !== undefined);
	const rows = $derived<readonly BimTakeoffLine[]>(view.value ?? []);

	let disciplineFilter = $state<string>('all');
	let bulkPctInput = $state('');

	const disciplineOptions = $derived([
		{ value: 'all', label: t('timeline.filter_all') },
		...[...new Set(rows.map((r) => r.discipline).filter(Boolean))].sort().map((disc) => ({
			value: disc,
			label: disc.toUpperCase()
		}))
	]);

	function statusTone(row: BimTakeoffLine): 'success' | 'warning' | 'destructive' | 'info' {
		switch (row.status) {
			case 'matched':
				return row.match_method === 'ai_sys1' || row.match_method === 'ai_sys2'
					? 'info'
					: 'success';
			case 'override':
				return 'info';
			case 'rate_missing':
				return 'warning';
			default:
				return 'destructive';
		}
	}

	function statusLabel(row: BimTakeoffLine): string {
		switch (row.status) {
			case 'matched':
				if (row.match_method === 'ai_sys1' || row.match_method === 'ai_sys2') {
					return row.match_confidence != null
						? t('bim_costing.status_ai_matched', { pct: Math.round(row.match_confidence * 100) })
						: t('bim_costing.status_matched');
				}
				return row.match_method === 'rule'
					? t('bim_costing.status_rule_matched')
					: t('bim_costing.status_matched');
			case 'override':
				return t('bim_costing.status_override');
			case 'rate_missing':
				return t('bim_costing.status_rate_missing');
			default:
				return row.match_method === 'ai_sys1'
					? t('bim_costing.status_unknown_catalog')
					: t('bim_costing.status_unmatched');
		}
	}

	type TakeoffTableRow = {
		readonly id: string;
		readonly _index: number;
		readonly raw: BimTakeoffLine;
		readonly matrix_code: string;
		readonly classification: string;
		readonly ifc_class: string;
		readonly discipline: string;
		readonly storey: string;
		readonly element_count: number;
		readonly measured_qty: string;
		readonly unit: string;
		readonly waste_factor_pct: string;
		readonly unit_rate: string;
		readonly amount: string;
		readonly carbon: string;
		readonly match_status: string;
	};

	const tableRows = $derived<readonly TakeoffTableRow[]>(
		rows
			.map((row, index) => ({ row, index }))
			.filter(({ row }) => disciplineFilter === 'all' || row.discipline === disciplineFilter)
			.map(({ row, index }) => ({
				id: `${row.asset_key}:${index}`,
				_index: index,
				raw: row,
				matrix_code: row.matrix_code ?? '—',
				classification: row.classification,
				ifc_class: row.ifc_class,
				discipline: row.discipline,
				storey: row.storey,
				element_count: row.element_count,
				measured_qty: row.measured_qty,
				unit: row.unit,
				waste_factor_pct: row.waste_factor_pct,
				unit_rate: row.unit_rate,
				amount: row.amount,
				carbon: row.carbon,
				match_status: statusLabel(row)
			}))
	);

	function updateField(
		index: number,
		field: 'measured_qty' | 'waste_factor_pct' | 'unit_rate',
		nextValue: string
	): void {
		if (view.mode !== 'edit') return;
		view.on_change(
			rows.map((row, i) => (i === index ? recomputeTakeoffLine(row, { [field]: nextValue }) : row))
		);
	}

	function applyBulkRateFactor(pctDelta: number): void {
		if (view.mode !== 'edit' || !Number.isFinite(pctDelta) || pctDelta === 0) return;
		const visibleIdx = new Set(tableRows.map((x) => x._index));
		const factor = addDecimal(ONE, divSafe(toDecimal(pctDelta), HUNDRED));
		view.on_change(
			rows.map((row, i) => {
				if (!visibleIdx.has(i)) return row;
				const curRate = toDecimal(row.unit_rate);
				if (!isPositiveDecimal(curRate)) return row;
				const nextRate = moneyStr(roundHalf(mulDecimal(curRate, factor), 2));
				return recomputeTakeoffLine(row, { unit_rate: nextRate });
			})
		);
	}

	const inlineCellInputClass =
		'border-border/60 bg-surface-input/50 text-right font-mono text-xs hover:border-input focus:border-input focus:bg-background disabled:cursor-default disabled:border-transparent disabled:bg-transparent disabled:opacity-100';

	const columns = $derived([
		{
			field: 'matrix_code' as const,
			label: t('bim_costing.col_matrix'),
			width: 116,
			cell: matrixCodeCell
		},
		{
			field: 'classification' as const,
			label: t('bim_costing.col_classification'),
			width: 248,
			cell: classificationCell
		},
		{ field: 'storey' as const, label: t('bim_costing.col_storey'), width: 88 },
		{
			field: 'element_count' as const,
			label: t('bim_costing.col_elements'),
			kind: { kind: 'int' as const },
			width: 76,
			align: 'end' as const
		},
		{
			field: 'measured_qty' as const,
			label: t('bim_costing.col_measured'),
			width: 116,
			align: 'end' as const,
			cell: measuredCell
		},
		{
			field: 'waste_factor_pct' as const,
			label: t('bim_costing.col_waste'),
			width: 96,
			align: 'end' as const,
			cell: wasteCell
		},
		{
			field: 'unit_rate' as const,
			label: t('bim_costing.col_rate'),
			width: 116,
			align: 'end' as const,
			cell: rateCell
		},
		{
			field: 'amount' as const,
			label: t('bim_costing.col_amount'),
			kind: { kind: 'decimal' as const, scale: 2 },
			width: 108,
			align: 'end' as const
		},
		{
			field: 'carbon' as const,
			label: t('bim_costing.col_carbon'),
			kind: { kind: 'decimal' as const, scale: 2 },
			width: 112,
			align: 'end' as const
		},
		{
			field: 'match_status' as const,
			label: t('bim_costing.col_match'),
			width: 112,
			cell: matchCell
		}
	]);
</script>

{#snippet disciplineControls()}
	<SegmentedControl
		options={disciplineOptions}
		value={disciplineFilter}
		on_change={(next) => (disciplineFilter = next)}
		label={t('models.item_matrix.fields.discipline')}
	/>
{/snippet}

{#snippet bulkRateTrailing()}
	{#if view.mode === 'edit'}
		<Inline gap="xs" align="center">
			<Input
				bind:value={bulkPctInput}
				type="number"
				inputmode="decimal"
				step="any"
				disabled={view.disabled}
				placeholder={t('bim_costing.bulk_pct_placeholder')}
				aria-label={t('bim_costing.bulk_adjust_rate')}
				class="font-mono text-xs"
			/>
			<Button
				variant="outline"
				disabled={view.disabled || !bulkPctInput.trim() || !Number.isFinite(Number(bulkPctInput))}
				onclick={() => {
					applyBulkRateFactor(Number(bulkPctInput));
					bulkPctInput = '';
				}}
			>
				<Icon name="lucide:percent" class="size-3.5" />
				{t('bim_costing.bulk_adjust_rate')}
			</Button>
		</Inline>
	{/if}
{/snippet}

{#snippet matrixCodeCell({ row }: { row: TakeoffTableRow })}
	<span class="font-mono text-xs">{row.matrix_code}</span>
{/snippet}

{#snippet classificationCell({ row }: { row: TakeoffTableRow })}
	<div
		class="flex min-w-0 items-center gap-1.5"
		title={[row.classification, row.ifc_class, row.raw.match_reason ?? '']
			.filter(Boolean)
			.join(' · ')}
	>
		<span class="min-w-0 truncate text-sm">{row.classification}</span>
		<span class="shrink-0 font-mono text-tiny text-muted-foreground">{row.ifc_class}</span>
	</div>
{/snippet}

{#snippet measuredCell({ row }: { row: TakeoffTableRow })}
	{#if view.mode === 'edit'}
		<Inline gap="xs" align="center" justify="end">
			<Input
				inputmode="decimal"
				aria-label={t('bim_costing.col_measured')}
				value={row.measured_qty}
				disabled={view.disabled}
				class={inlineCellInputClass}
				oninput={(e) => updateField(row._index, 'measured_qty', e.currentTarget.value)}
			/>
			<span class="shrink-0 text-micro text-muted-foreground">{row.unit}</span>
		</Inline>
	{:else}
		<span class="font-mono tabular-nums">{`${row.measured_qty} ${row.unit}`}</span>
	{/if}
{/snippet}

{#snippet wasteCell({ row }: { row: TakeoffTableRow })}
	{#if view.mode === 'edit'}
		<Inline gap="xs" align="center" justify="end">
			<Input
				inputmode="decimal"
				aria-label={t('bim_costing.col_waste')}
				value={row.waste_factor_pct}
				disabled={view.disabled}
				class={inlineCellInputClass}
				oninput={(e) => updateField(row._index, 'waste_factor_pct', e.currentTarget.value)}
			/>
			<span class="shrink-0 text-micro text-muted-foreground">{'%'}</span>
		</Inline>
	{:else}
		<span class="font-mono tabular-nums">{`${row.waste_factor_pct}%`}</span>
	{/if}
{/snippet}

{#snippet rateCell({ row }: { row: TakeoffTableRow })}
	{#if view.mode === 'edit'}
		<Input
			inputmode="decimal"
			aria-label={t('bim_costing.col_rate')}
			value={row.unit_rate}
			disabled={view.disabled}
			class={inlineCellInputClass}
			oninput={(e) => updateField(row._index, 'unit_rate', e.currentTarget.value)}
		/>
	{:else}
		<span class="font-mono tabular-nums">{row.unit_rate}</span>
	{/if}
{/snippet}

{#snippet matchCell({ row }: { row: TakeoffTableRow })}
	<Badge variant={statusTone(row.raw)} class="whitespace-nowrap">{row.match_status}</Badge>
{/snippet}

{#snippet takeoffGrid()}
	<Table
		{ctx}
		of={tableRows}
		key="bim:takeoff"
		layout="grid"
		toolbar={{
			title: t('bim_costing.takeoff_table'),
			controls: disciplineControls,
			trailing: bulkRateTrailing,
			export: false,
			select: false,
			new: false
		}}
		{columns}
	/>
{/snippet}

{#if rows.length === 0}
	<span class="text-sm text-muted-foreground">{t('bim_costing.empty_takeoff')}</span>
{:else if hasShell}
	{#if fill}
		<Bound size="fill" min_height="12rem">
			{@render takeoffGrid()}
		</Bound>
	{:else}
		<Bound height="26rem">
			{@render takeoffGrid()}
		</Bound>
	{/if}
{:else}
	<Stack gap="sm">
		<Table {ctx} of={tableRows} controlled embedded layout="grid" {columns} />
	</Stack>
{/if}
