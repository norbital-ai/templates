<script lang="ts">
	import type { Row } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Combobox,
		enum_text,
		FieldControl,
		Icon,
		Input,
		Sheet,
		Spinner,
		type ComboboxOption
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Grid, Stack, Surface } from '@norbital-ai/ui/layout';
	import { TRADE_SPECIALTIES, type TradeSpecialty } from '../../../service/trades/+service.js';

	export type MatrixUnit = Row<'item_matrix'>['unit'];
	export type DirectMatrixBasis = Exclude<Row<'item_matrix'>['quantity_basis'], 'derived'>;
	export type MatrixDiscipline = Row<'item_matrix'>['discipline'];

	export type NewItemDraft = {
		readonly code: string;
		readonly name: string;
		readonly discipline: MatrixDiscipline;
		readonly trade: TradeSpecialty;
		readonly unit: MatrixUnit;
		readonly basis: DirectMatrixBasis;
		readonly rate: string | number;
		readonly waste: string | number;
		readonly carbon: string | number;
	};

	const UNIT_VALUES: readonly MatrixUnit[] = ['ea', 'm', 'm2', 'm3', 'kg', 'ls', 'month', 'pct'];
	const BASIS_VALUES: readonly DirectMatrixBasis[] = [
		'count',
		'length',
		'area',
		'volume',
		'weight'
	];
	const DISCIPLINE_VALUES: readonly MatrixDiscipline[] = [
		'architecture',
		'structural',
		'mep',
		'civil',
		'preliminaries',
		'general'
	];

	function basisForUnit(unit: MatrixUnit): DirectMatrixBasis {
		switch (unit) {
			case 'm':
				return 'length';
			case 'm2':
				return 'area';
			case 'm3':
				return 'volume';
			case 'kg':
				return 'weight';
			default:
				return 'count';
		}
	}

	let {
		ctx,
		open,
		currency,
		targetLabel,
		draft,
		submitting,
		onPatchDraft,
		onSubmit,
		onClose
	}: {
		ctx: PageContext;
		open: boolean;
		currency: string;
		targetLabel: string | null;
		draft: NewItemDraft | null;
		submitting: boolean;
		onPatchDraft: (patch: Partial<NewItemDraft>) => void;
		onSubmit: () => void;
		onClose: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const uid = $props.id();
	const rawT = (key: string): string => {
		const words: { t(k: string): string } = ctx;
		return words.t(key);
	};

	const unitOptions = $derived<readonly ComboboxOption<MatrixUnit>[]>(
		UNIT_VALUES.map((value) => ({
			value,
			label: enum_text(value, { t: rawT, model: 'item_matrix', field: 'unit' })
		}))
	);
	const basisOptions = $derived<readonly ComboboxOption<DirectMatrixBasis>[]>(
		BASIS_VALUES.map((value) => ({
			value,
			label: enum_text(value, { t: rawT, model: 'item_matrix', field: 'quantity_basis' })
		}))
	);
	const disciplineOptions = $derived<readonly ComboboxOption<MatrixDiscipline>[]>(
		DISCIPLINE_VALUES.map((value) => ({
			value,
			label: enum_text(value, { t: rawT, model: 'item_matrix', field: 'discipline' })
		}))
	);
	const tradeOptions = $derived<readonly ComboboxOption<TradeSpecialty>[]>(
		TRADE_SPECIALTIES.map((value) => ({
			value,
			label: enum_text(value, { t: rawT, model: 'item_matrix', field: 'trade_specialty' })
		}))
	);
</script>

<Sheet
	{open}
	on_open_change={(next) => {
		if (!next && !submitting) onClose();
	}}
	title={t('bim_step.new_matrix_title')}
	memory="construction:bim-add-item"
>
	{#if draft !== null}
		<Bound size="content" inset>
			<Stack gap="md">
				{#if targetLabel}
					<Surface tone="subtle" padding="xs" radius="control">
						<span class="text-xs font-medium text-foreground">
							{t('bim_bench.assign_to_asset', { label: targetLabel })}
						</span>
					</Surface>
				{/if}
				<Grid minimum="compact" gap="sm">
					<FieldControl id={`${uid}-add-code`} label={t('models.item_matrix.fields.code')} required>
						<Input
							id={`${uid}-add-code`}
							value={draft.code}
							autocapitalize="none"
							autocorrect="off"
							spellcheck={false}
							oninput={(e) => onPatchDraft({ code: e.currentTarget.value })}
							disabled={submitting}
							placeholder={t('models.item_matrix.fields.code')}
							class="font-mono text-xs"
						/>
					</FieldControl>
					<FieldControl id={`${uid}-add-name`} label={t('models.item_matrix.fields.name')} required>
						<Input
							id={`${uid}-add-name`}
							value={draft.name}
							oninput={(e) => onPatchDraft({ name: e.currentTarget.value })}
							disabled={submitting}
							class="text-xs"
						/>
					</FieldControl>
					<FieldControl
						id={`${uid}-add-discipline`}
						label={t('models.item_matrix.fields.discipline')}
					>
						<Combobox
							id={`${uid}-add-discipline`}
							options={disciplineOptions}
							value={draft.discipline}
							disabled={submitting}
							searchable={false}
							on_change={(next) => {
								if (next) onPatchDraft({ discipline: next });
							}}
						/>
					</FieldControl>
					<FieldControl
						id={`${uid}-add-trade`}
						label={t('models.item_matrix.fields.trade_specialty')}
					>
						<Combobox
							id={`${uid}-add-trade`}
							options={tradeOptions}
							value={draft.trade}
							disabled={submitting}
							searchable={true}
							on_change={(next) => {
								if (next) onPatchDraft({ trade: next });
							}}
						/>
					</FieldControl>
					<FieldControl id={`${uid}-add-unit`} label={t('models.item_matrix.fields.unit')}>
						<Combobox
							id={`${uid}-add-unit`}
							options={unitOptions}
							value={draft.unit}
							disabled={submitting}
							searchable={false}
							on_change={(next) => {
								if (next) onPatchDraft({ unit: next, basis: basisForUnit(next) });
							}}
						/>
					</FieldControl>
					<FieldControl
						id={`${uid}-add-basis`}
						label={t('models.item_matrix.fields.quantity_basis')}
					>
						<Combobox
							id={`${uid}-add-basis`}
							options={basisOptions}
							value={draft.basis}
							disabled={submitting}
							searchable={false}
							on_change={(next) => {
								if (next) onPatchDraft({ basis: next });
							}}
						/>
					</FieldControl>
					<FieldControl
						id={`${uid}-add-rate`}
						label={`${t('models.item_matrix.fields.unit_rate')} (${currency})`}
					>
						<Input
							id={`${uid}-add-rate`}
							value={draft.rate}
							oninput={(e) => onPatchDraft({ rate: e.currentTarget.value })}
							disabled={submitting}
							type="number"
							inputmode="decimal"
							step="any"
							class="text-right font-mono text-xs tabular-nums"
						/>
					</FieldControl>
					<FieldControl
						id={`${uid}-add-waste`}
						label={t('models.item_matrix.fields.waste_factor_pct')}
					>
						<Input
							id={`${uid}-add-waste`}
							value={draft.waste}
							oninput={(e) => onPatchDraft({ waste: e.currentTarget.value })}
							disabled={submitting}
							type="number"
							inputmode="decimal"
							step="any"
							class="text-right font-mono text-xs tabular-nums"
						/>
					</FieldControl>
					<FieldControl
						id={`${uid}-add-carbon`}
						label={t('models.item_matrix.fields.carbon_factor')}
					>
						<Input
							id={`${uid}-add-carbon`}
							value={draft.carbon}
							oninput={(e) => onPatchDraft({ carbon: e.currentTarget.value })}
							disabled={submitting}
							type="number"
							inputmode="decimal"
							step="any"
							class="text-right font-mono text-xs tabular-nums"
						/>
					</FieldControl>
				</Grid>
			</Stack>
		</Bound>
	{/if}
	{#snippet footer()}
		{#if draft !== null}
			<Cluster justify="end" gap="xs" class="w-full">
				<Button variant="ghost" disabled={submitting} onclick={onClose}>
					{t('bim_step.cancel')}
				</Button>
				<Button
					variant="brand"
					disabled={submitting || !draft.code.trim() || !draft.name.trim()}
					onclick={onSubmit}
				>
					{#if submitting}
						<Spinner class="size-3.5" />
					{:else}
						<Icon name="lucide:plus" class="size-3.5" />
					{/if}
					{t('bim_step.create_matrix_item')}
				</Button>
			</Cluster>
		{/if}
	{/snippet}
</Sheet>
