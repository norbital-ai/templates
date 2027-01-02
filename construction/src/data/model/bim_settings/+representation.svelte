<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Cluster, Column, Grid, Inline, Stack, Surface } from '@norbital-ai/ui/layout';
	import {
		Alert,
		Badge,
		Button,
		Field,
		FieldControl,
		Icon,
		Input,
		RecordForm,
		Section,
		type FieldEditor,
		type FieldView,
		type FormState
	} from '@norbital-ai/ui';

	let {
		view,
		ctx
	}: { view: ModelRecordView<'bim_settings'>; ctx: ModelPageContext<'bim_settings'> } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const uid = $props.id();

	let newMatKey = $state('');
	let newMatVal = $state('');
	let newSvcKey = $state('');
	let newSvcTerms = $state('');
	let aliasDrafts = $state<Readonly<Record<string, string>>>({});

	function toDensityEntries(raw: unknown): {
		readonly entries: readonly { key: string; value: number }[];
		readonly invalid: boolean;
	} {
		if (raw == null) return { entries: [], invalid: false };
		if (typeof raw !== 'object' || Array.isArray(raw)) return { entries: [], invalid: true };
		let invalid = false;
		const entries: { key: string; value: number }[] = [];
		for (const [key, v] of Object.entries(raw)) {
			const n = typeof v === 'number' ? v : Number(v);
			if (Number.isFinite(n) && n > 0) entries.push({ key, value: n });
			else invalid = true;
		}
		entries.sort((a, b) => a.key.localeCompare(b.key));
		return { entries, invalid };
	}

	function toAliasEntries(raw: unknown): {
		readonly entries: readonly { key: string; terms: string }[];
		readonly invalid: boolean;
	} {
		if (raw == null) return { entries: [], invalid: false };
		if (typeof raw !== 'object' || Array.isArray(raw)) return { entries: [], invalid: true };
		let invalid = false;
		const entries: { key: string; terms: string }[] = [];
		for (const [key, v] of Object.entries(raw)) {
			if (!Array.isArray(v)) {
				invalid = true;
				continue;
			}
			const strings = v.filter((x): x is string => typeof x === 'string');
			if (strings.length !== v.length) invalid = true;
			entries.push({ key, terms: strings.join(', ') });
		}
		entries.sort((a, b) => a.key.localeCompare(b.key));
		return { entries, invalid };
	}

	function parseTerms(raw: string): string[] {
		return raw
			.split(',')
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean);
	}

	type PresetField =
		| 'min_confidence'
		| 'duplicate_center_tol_m'
		| 'shape_tolerance_pct'
		| 'connection_gap_tol_m'
		| 'variance_flag_pct'
		| 'auto_reclassify_generic'
		| 'auto_split_multi_storey'
		| 'auto_deduplicate';
	type PresetKey = 'corenet_strict' | 'tender_1pct' | 'concept';

	const PRESETS: Readonly<
		Record<PresetKey, readonly (readonly [PresetField, string | boolean])[]>
	> = {
		corenet_strict: [
			['min_confidence', '0.80'],
			['duplicate_center_tol_m', '0.030'],
			['shape_tolerance_pct', '2.0'],
			['connection_gap_tol_m', '0.050'],
			['variance_flag_pct', '5.0'],
			['auto_reclassify_generic', true],
			['auto_split_multi_storey', true],
			['auto_deduplicate', true]
		],
		tender_1pct: [
			['min_confidence', '0.75'],
			['duplicate_center_tol_m', '0.050'],
			['shape_tolerance_pct', '2.5'],
			['connection_gap_tol_m', '0.050'],
			['variance_flag_pct', '10.0'],
			['auto_reclassify_generic', true],
			['auto_split_multi_storey', true],
			['auto_deduplicate', true]
		],
		concept: [
			['min_confidence', '0.62'],
			['duplicate_center_tol_m', '0.080'],
			['shape_tolerance_pct', '5.0'],
			['connection_gap_tol_m', '0.100'],
			['variance_flag_pct', '20.0'],
			['auto_reclassify_generic', true],
			['auto_split_multi_storey', false],
			['auto_deduplicate', true]
		]
	};

	function applyPreset(form: FormState, preset: PresetKey): void {
		for (const [field, value] of PRESETS[preset]) {
			form.set(field, value);
		}
	}
</script>

{#snippet densitiesView(field: FieldView)}
	{@const { entries, invalid } = toDensityEntries(field.value)}
	<Stack gap="xs">
		{#if invalid}
			<Alert.Root variant="destructive">
				<Alert.Title>{t('bim_settings.invalid_map')}</Alert.Title>
			</Alert.Root>
		{/if}
		{#if entries.length === 0}
			<span class="text-sm text-muted-foreground">{t('component.no_value')}</span>
		{:else}
			<Cluster gap="xs">
				{#each entries as item (item.key)}
					<Badge variant="outline" class="font-mono text-micro">
						{`${item.key}: ${item.value} kg/m³`}
					</Badge>
				{/each}
			</Cluster>
		{/if}
	</Stack>
{/snippet}

{#snippet densitiesEditor(field: FieldEditor)}
	{@const { entries, invalid } = toDensityEntries(field.value)}
	<Stack gap="xs">
		{#if invalid}
			<Alert.Root variant="destructive">
				<Alert.Title>{t('bim_settings.invalid_map')}</Alert.Title>
			</Alert.Root>
		{/if}
		<Surface tone="card" padding="none" radius="control">
			<Stack gap="none" divided>
				{#each entries as item (item.key)}
					<Surface tone="transparent" padding="xs" radius="none" bordered={false}>
						<Cluster align="center" justify="between" gap="sm">
							<span class="font-mono text-xs text-foreground">{item.key}</span>
							<Inline gap="xs" align="center">
								<Input
									type="number"
									inputmode="decimal"
									step="any"
									value={String(item.value)}
									disabled={field.disabled}
									aria-label={item.key}
									class="font-mono text-xs"
									oninput={(e) => {
										const n = Number(e.currentTarget.value);
										if (!Number.isFinite(n) || n <= 0) return;
										field.on_change(
											Object.fromEntries(
												entries.map((row) => [row.key, row.key === item.key ? n : row.value])
											)
										);
									}}
								/>
								<Button
									size="icon"
									variant="ghost"
									disabled={field.disabled}
									aria-label={t('zones.remove')}
									onclick={() => {
										field.on_change(
											Object.fromEntries(
												entries
													.filter((row) => row.key !== item.key)
													.map((row) => [row.key, row.value])
											)
										);
									}}
								>
									<Icon name="lucide:x" class="size-3.5" />
								</Button>
							</Inline>
						</Cluster>
					</Surface>
				{/each}
			</Stack>
		</Surface>
		{#if !field.disabled}
			<Grid minimum="compact" gap="xs" align="end">
				<FieldControl id={`${uid}-new-mat-key`} label={t('bim_settings.material_label')}>
					<Input
						id={`${uid}-new-mat-key`}
						bind:value={newMatKey}
						autocapitalize="none"
						autocorrect="off"
						spellcheck={false}
						placeholder={t('bim_settings.add_material_placeholder')}
						aria-label={t('bim_settings.material_label')}
						class="text-xs"
					/>
				</FieldControl>
				<FieldControl id={`${uid}-new-mat-val`} label={t('bim_settings.density_label')}>
					<Inline gap="xs" align="center">
						<Input
							id={`${uid}-new-mat-val`}
							bind:value={newMatVal}
							type="number"
							inputmode="decimal"
							step="any"
							placeholder="7850"
							aria-label={t('bim_settings.density_label')}
							class="font-mono text-xs"
						/>
						<Button
							variant="outline"
							class="shrink-0"
							onclick={() => {
								const k = newMatKey.trim().toLowerCase();
								const v = Number(newMatVal);
								if (!k || !Number.isFinite(v) || v <= 0) return;
								field.on_change(
									Object.fromEntries([
										...entries.map((row) => [row.key, row.value] as const),
										[k, v] as const
									])
								);
								newMatKey = '';
								newMatVal = '';
							}}
						>
							<Icon name="lucide:plus" class="size-3.5" />
							{t('bim_settings.add_row')}
						</Button>
					</Inline>
				</FieldControl>
			</Grid>
		{/if}
	</Stack>
{/snippet}

{#snippet aliasesView(field: FieldView)}
	{@const { entries, invalid } = toAliasEntries(field.value)}
	<Stack gap="xs">
		{#if invalid}
			<Alert.Root variant="destructive">
				<Alert.Title>{t('bim_settings.invalid_map')}</Alert.Title>
			</Alert.Root>
		{/if}
		{#if entries.length === 0}
			<span class="text-sm text-muted-foreground">{t('component.no_value')}</span>
		{:else}
			<Stack gap="xs">
				{#each entries as item (item.key)}
					<Cluster gap="sm" align="baseline">
						<Badge variant="outline" class="font-mono text-tiny">{item.key}</Badge>
						<span class="text-meta">{item.terms}</span>
					</Cluster>
				{/each}
			</Stack>
		{/if}
	</Stack>
{/snippet}

{#snippet aliasesEditor(field: FieldEditor)}
	{@const { entries, invalid } = toAliasEntries(field.value)}
	<Stack gap="xs">
		{#if invalid}
			<Alert.Root variant="destructive">
				<Alert.Title>{t('bim_settings.invalid_map')}</Alert.Title>
			</Alert.Root>
		{/if}
		<Surface tone="card" padding="none" radius="control">
			<Stack gap="none" divided>
				{#each entries as item (item.key)}
					<Surface tone="transparent" padding="xs" radius="none" bordered={false}>
						<Grid minimum="compact" gap="xs" align="center">
							<span class="font-mono text-xs text-foreground">{item.key}</span>
							<Inline gap="xs" align="center">
								<Input
									value={aliasDrafts[item.key] ?? item.terms}
									disabled={field.disabled}
									aria-label={item.key}
									class="text-xs"
									oninput={(e) => {
										const raw = e.currentTarget.value;
										aliasDrafts = { ...aliasDrafts, [item.key]: raw };
										const parsed = parseTerms(raw);
										field.on_change(
											Object.fromEntries(
												entries.map((row) => [
													row.key,
													row.key === item.key ? parsed : parseTerms(row.terms)
												])
											)
										);
									}}
									onblur={() => {
										const { [item.key]: _, ...rest } = aliasDrafts;
										aliasDrafts = rest;
									}}
								/>
								<Button
									size="icon"
									variant="ghost"
									disabled={field.disabled}
									aria-label={t('zones.remove')}
									onclick={() => {
										field.on_change(
											Object.fromEntries(
												entries
													.filter((row) => row.key !== item.key)
													.map((row) => [row.key, parseTerms(row.terms)])
											)
										);
									}}
								>
									<Icon name="lucide:x" class="size-3.5" />
								</Button>
							</Inline>
						</Grid>
					</Surface>
				{/each}
			</Stack>
		</Surface>
		{#if !field.disabled}
			<Grid minimum="compact" gap="xs" align="end">
				<FieldControl id={`${uid}-new-svc-key`} label={t('bim_settings.service_key_label')}>
					<Input
						id={`${uid}-new-svc-key`}
						bind:value={newSvcKey}
						autocapitalize="none"
						autocorrect="off"
						spellcheck={false}
						placeholder={t('bim_settings.add_service_key_placeholder')}
						aria-label={t('bim_settings.service_key_label')}
						class="font-mono text-xs"
					/>
				</FieldControl>
				<FieldControl id={`${uid}-new-svc-terms`} label={t('bim_settings.service_terms_label')}>
					<Inline gap="xs" align="center">
						<Input
							id={`${uid}-new-svc-terms`}
							bind:value={newSvcTerms}
							placeholder={t('bim_settings.add_service_terms_placeholder')}
							aria-label={t('bim_settings.service_terms_label')}
							class="text-xs"
						/>
						<Button
							variant="outline"
							class="shrink-0"
							onclick={() => {
								const k = newSvcKey.trim().toLowerCase().replace(/\s+/g, '_');
								const terms = parseTerms(newSvcTerms);
								if (!k || terms.length === 0) return;
								field.on_change(
									Object.fromEntries([
										...entries.map((row) => [row.key, parseTerms(row.terms)] as const),
										[k, terms] as const
									])
								);
								newSvcKey = '';
								newSvcTerms = '';
							}}
						>
							<Icon name="lucide:plus" class="size-3.5" />
							{t('bim_settings.add_row')}
						</Button>
					</Inline>
				</FieldControl>
			</Grid>
		{/if}
	</Stack>
{/snippet}

{#snippet presetActions(form: FormState | undefined)}
	{#if form}
		<Cluster gap="xs" align="center">
			<Button variant="ghost" onclick={() => applyPreset(form, 'corenet_strict')}>
				{t('bim_settings.preset_corenet')}
			</Button>
			<Button variant="ghost" onclick={() => applyPreset(form, 'tender_1pct')}>
				{t('bim_settings.preset_tender')}
			</Button>
			<Button variant="ghost" onclick={() => applyPreset(form, 'concept')}>
				{t('bim_settings.preset_concept')}
			</Button>
		</Cluster>
	{/if}
{/snippet}

<RecordForm {ctx} {view} subtitle={['code']}>
	<Section
		icon="lucide:sparkles"
		first
		name="cleanup"
		title={t('section.bim_cleanup')}
		{...view.mode === 'view' ? {} : { actions: presetActions }}
	>
		<Grid minimum="compact">
			<Field {ctx} name="name" />
			<Field {ctx} name="code" />
			<Field {ctx} name="auto_reclassify_generic" />
			<Field {ctx} name="auto_split_multi_storey" />
			<Field {ctx} name="auto_deduplicate" />
			<Column span="all"><Field {ctx} name="exclude_ifc_classes" /></Column>
		</Grid>
	</Section>

	<Section icon="lucide:ruler" name="metrology" title={t('section.bim_metrology')}>
		<Grid minimum="compact">
			<Field {ctx} name="min_confidence" />
			<Field {ctx} name="duplicate_center_tol_m" />
			<Field {ctx} name="shape_tolerance_pct" />
			<Field {ctx} name="connection_gap_tol_m" />
			<Field {ctx} name="variance_flag_pct" />
			<Field {ctx} name="size_band_step_mm" />
		</Grid>
	</Section>

	<Section icon="lucide:cpu" name="classification" title={t('section.bim_ai_classification')}>
		<Grid minimum="compact">
			<Column span="all">
				<Field {ctx} name="service_aliases" view={aliasesView} editor={aliasesEditor} />
			</Column>
			<Column span="all">
				<Field {ctx} name="material_densities" view={densitiesView} editor={densitiesEditor} />
			</Column>
		</Grid>
	</Section>

	<Section
		icon="lucide:sliders-horizontal"
		name="advanced"
		title={t('section.bim_advanced')}
		default_open={false}
	>
		<Grid minimum="compact">
			<Field {ctx} name="max_visual_archetypes" />
			<Field {ctx} name="max_candidates" />
			<Field {ctx} name="max_proposals" />
			<Column span="all"><Field {ctx} name="size_bands_mm" /></Column>
			<Column span="all"><Field {ctx} name="extra_property_keys" /></Column>
			<Column span="all"><Field {ctx} name="notes" /></Column>
		</Grid>
	</Section>
</RecordForm>
