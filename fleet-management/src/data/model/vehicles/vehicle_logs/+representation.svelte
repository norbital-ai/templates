<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		Alert,
		Button,
		Checkbox,
		Field,
		type FieldEditor,
		Icon,
		Input,
		Label,
		RecordForm,
		type RecordView,
		Section,
		use_record_controller
	} from '@norbital-ai/ui';
	import { create_toggle_group } from '@norbital-ai/ui/behaviors';
	import { Result, Schema } from 'effect';

	type LogKind = 'inspection' | 'maintenance' | 'fuel' | 'incident';

	const InspectionDetailsSchema = Schema.Struct({
		kind: Schema.Literal('inspection'),
		inspection_result: Schema.optional(
			Schema.NullOr(Schema.Literals(['pass', 'minor_defect', 'critical_defect']))
		),
		tires_ok: Schema.optional(Schema.NullOr(Schema.Boolean)),
		brakes_ok: Schema.optional(Schema.NullOr(Schema.Boolean)),
		lights_ok: Schema.optional(Schema.NullOr(Schema.Boolean)),
		fluids_ok: Schema.optional(Schema.NullOr(Schema.Boolean)),
		safety_kit_ok: Schema.optional(Schema.NullOr(Schema.Boolean)),
		defect_notes: Schema.optional(Schema.NullOr(Schema.String))
	});

	const MaintenanceDetailsSchema = Schema.Struct({
		kind: Schema.Literal('maintenance'),
		service_type: Schema.optional(
			Schema.NullOr(
				Schema.Literals(['preventive', 'corrective', 'tyre', 'body', 'statutory_inspection'])
			)
		),
		vendor_name: Schema.optional(Schema.NullOr(Schema.String)),
		invoice_ref: Schema.optional(Schema.NullOr(Schema.String)),
		next_service_km: Schema.optional(Schema.NullOr(Schema.Number)),
		next_service_date: Schema.optional(Schema.NullOr(Schema.String))
	});

	const FuelDetailsSchema = Schema.Struct({
		kind: Schema.Literal('fuel'),
		fuel_liters: Schema.optional(Schema.NullOr(Schema.Number)),
		unit_price: Schema.optional(Schema.NullOr(Schema.Number)),
		station_name: Schema.optional(Schema.NullOr(Schema.String)),
		km_per_liter: Schema.optional(Schema.NullOr(Schema.Number)),
		toll_ref: Schema.optional(Schema.NullOr(Schema.String))
	});

	const IncidentDetailsSchema = Schema.Struct({
		kind: Schema.Literal('incident'),
		incident_type: Schema.optional(
			Schema.NullOr(Schema.Literals(['traffic_summons', 'accident', 'breakdown', 'cargo_damage']))
		),
		reference_no: Schema.optional(Schema.NullOr(Schema.String)),
		authority_or_insurer: Schema.optional(Schema.NullOr(Schema.String)),
		demerit_points: Schema.optional(Schema.NullOr(Schema.Number)),
		due_date: Schema.optional(Schema.NullOr(Schema.String))
	});

	const DetailsSchema = Schema.Union([
		InspectionDetailsSchema,
		MaintenanceDetailsSchema,
		FuelDetailsSchema,
		IncidentDetailsSchema
	]);
	type Details = typeof DetailsSchema.Type;
	type DecodedDetails =
		| { readonly status: 'empty' }
		| { readonly status: 'ok'; readonly value: Details }
		| { readonly status: 'error'; readonly message: string };

	let { view, ctx }: { view: RecordView<'vehicle_logs'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const uid = $props.id();
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const hideVehicle = $derived(view.mode === 'create' && view.values.vehicle_id != null);

	const kindOptions = $derived<
		readonly { readonly value: LogKind; readonly label: string; readonly icon: string }[]
	>([
		{
			value: 'inspection',
			label: t('models.vehicle_logs.fields.kind.inspection'),
			icon: 'lucide:clipboard-check'
		},
		{
			value: 'maintenance',
			label: t('models.vehicle_logs.fields.kind.maintenance'),
			icon: 'lucide:wrench'
		},
		{ value: 'fuel', label: t('models.vehicle_logs.fields.kind.fuel'), icon: 'lucide:fuel' },
		{
			value: 'incident',
			label: t('models.vehicle_logs.fields.kind.incident'),
			icon: 'lucide:triangle-alert'
		}
	]);

	const activeKind = $derived.by<LogKind>(() => {
		const raw =
			liveForm?.get('kind') ?? record?.kind ?? (view.mode === 'create' ? view.values.kind : null);
		if (raw === 'inspection' || raw === 'maintenance' || raw === 'fuel' || raw === 'incident') {
			return raw;
		}
		return 'inspection';
	});

	const kindGroup = create_toggle_group({
		items: () => kindOptions.map((o) => o.value),
		mode: 'single',
		value: () => [activeKind],
		on_change: (values) => {
			const next = values[0];
			if (
				(next === 'inspection' ||
					next === 'maintenance' ||
					next === 'fuel' ||
					next === 'incident') &&
				liveForm &&
				next !== activeKind
			) {
				liveForm.set('kind', next);
				liveForm.set('details', null);
			}
		}
	});

	function readDetails(val: unknown): DecodedDetails {
		if (val == null) return { status: 'empty' };
		const decoded = Schema.decodeUnknownResult(DetailsSchema, { onExcessProperty: 'error' })(val);
		if (Result.isFailure(decoded)) {
			return { status: 'error', message: decoded.failure.message };
		}
		return { status: 'ok', value: decoded.success };
	}

	function writeDetails(field: FieldEditor, next: Details): void {
		const clean: Record<string, string | number | boolean | null> = {};
		for (const [k, v] of Object.entries(next)) {
			if (v !== undefined) clean[k] = v;
		}
		field.on_change(clean);
	}
</script>

{#snippet kindSwitcher(field: FieldEditor)}
	<div
		class="inline-flex flex-wrap items-center gap-0.5 rounded-control border border-border bg-muted/40 p-0.5"
		{...kindGroup.root_attrs()}
		aria-label={t('models.vehicle_logs.fields.kind')}
	>
		{#each kindOptions as opt (opt.value)}
			<Button
				{...kindGroup.item_attrs(opt.value)}
				{@attach kindGroup.item(opt.value)}
				disabled={field.disabled}
				variant={activeKind === opt.value ? 'secondary' : 'ghost'}
				class="h-7 px-2.5 text-xs"
			>
				<Icon name={opt.icon} class="size-3.5" />
				{opt.label}
			</Button>
		{/each}
	</div>
{/snippet}

{#snippet detailsEditor(field: FieldEditor)}
	{@const decoded = readDetails(field.value)}
	{#if decoded.status === 'error'}
		<Alert.Root variant="destructive">
			<Alert.Title>{t('log_details.corrupt_payload')}</Alert.Title>
			<Alert.Description>{decoded.message}</Alert.Description>
		</Alert.Root>
	{:else if activeKind === 'inspection'}
		{@const d =
			decoded.status === 'ok' && decoded.value.kind === 'inspection' ? decoded.value : null}
		<Grid minimum="card" gap="sm">
			<Stack gap="xs">
				<Label>{t('log_details.inspection_result')}</Label>
				<Inline gap="xs">
					{#each ['pass', 'minor_defect', 'critical_defect'] as const as res (res)}
						<Button
							variant={(d?.inspection_result ?? 'pass') === res ? 'secondary' : 'outline'}
							disabled={field.disabled}
							onclick={() =>
								writeDetails(field, { ...(d ?? { kind: 'inspection' }), inspection_result: res })}
						>
							{t(
								`log_details.result_${res === 'critical_defect' ? 'critical' : res === 'minor_defect' ? 'minor' : 'pass'}`
							)}
						</Button>
					{/each}
				</Inline>
			</Stack>
			<Inline gap="md" align="center">
				<Inline gap="xs" align="center">
					<Checkbox
						id={`${uid}-tires`}
						checked={d?.tires_ok ?? true}
						disabled={field.disabled}
						on_checked_change={(v) =>
							writeDetails(field, { ...(d ?? { kind: 'inspection' }), tires_ok: Boolean(v) })}
					/>
					<Label for={`${uid}-tires`}>{t('log_details.tires_ok')}</Label>
				</Inline>
				<Inline gap="xs" align="center">
					<Checkbox
						id={`${uid}-brakes`}
						checked={d?.brakes_ok ?? true}
						disabled={field.disabled}
						on_checked_change={(v) =>
							writeDetails(field, { ...(d ?? { kind: 'inspection' }), brakes_ok: Boolean(v) })}
					/>
					<Label for={`${uid}-brakes`}>{t('log_details.brakes_ok')}</Label>
				</Inline>
				<Inline gap="xs" align="center">
					<Checkbox
						id={`${uid}-lights`}
						checked={d?.lights_ok ?? true}
						disabled={field.disabled}
						on_checked_change={(v) =>
							writeDetails(field, { ...(d ?? { kind: 'inspection' }), lights_ok: Boolean(v) })}
					/>
					<Label for={`${uid}-lights`}>{t('log_details.lights_ok')}</Label>
				</Inline>
				<Inline gap="xs" align="center">
					<Checkbox
						id={`${uid}-fluids`}
						checked={d?.fluids_ok ?? true}
						disabled={field.disabled}
						on_checked_change={(v) =>
							writeDetails(field, { ...(d ?? { kind: 'inspection' }), fluids_ok: Boolean(v) })}
					/>
					<Label for={`${uid}-fluids`}>{t('log_details.fluids_ok')}</Label>
				</Inline>
			</Inline>
			<Column span="all">
				<Stack gap="xs">
					<Label for={`${uid}-defect`}>{t('log_details.defect_notes')}</Label>
					<Input
						id={`${uid}-defect`}
						value={d?.defect_notes ?? ''}
						disabled={field.disabled}
						oninput={(e) =>
							writeDetails(field, {
								...(d ?? { kind: 'inspection' }),
								defect_notes: e.currentTarget.value
							})}
					/>
				</Stack>
			</Column>
		</Grid>
	{:else if activeKind === 'maintenance'}
		{@const d =
			decoded.status === 'ok' && decoded.value.kind === 'maintenance' ? decoded.value : null}
		<Grid minimum="card" gap="sm">
			<Column span="all">
				<Stack gap="xs">
					<Label>{t('log_details.service_type_label')}</Label>
					<Inline gap="xs">
						{#each ['preventive', 'corrective', 'tyre', 'body', 'statutory_inspection'] as const as st (st)}
							<Button
								variant={(d?.service_type ?? 'preventive') === st ? 'secondary' : 'outline'}
								disabled={field.disabled}
								onclick={() =>
									writeDetails(field, { ...(d ?? { kind: 'maintenance' }), service_type: st })}
							>
								{t(
									st === 'preventive'
										? 'log_details.service_preventive'
										: st === 'corrective'
											? 'log_details.service_corrective'
											: st === 'tyre'
												? 'log_details.service_tyre'
												: st === 'body'
													? 'log_details.service_body'
													: 'log_details.service_statutory'
								)}
							</Button>
						{/each}
					</Inline>
				</Stack>
			</Column>
			<Stack gap="xs">
				<Label for={`${uid}-vendor`}>{t('log_details.vendor_name')}</Label>
				<Input
					id={`${uid}-vendor`}
					value={d?.vendor_name ?? ''}
					disabled={field.disabled}
					oninput={(e) =>
						writeDetails(field, {
							...(d ?? { kind: 'maintenance' }),
							vendor_name: e.currentTarget.value
						})}
				/>
			</Stack>
			<Stack gap="xs">
				<Label for={`${uid}-inv`}>{t('log_details.invoice_ref')}</Label>
				<Input
					id={`${uid}-inv`}
					value={d?.invoice_ref ?? ''}
					disabled={field.disabled}
					oninput={(e) =>
						writeDetails(field, {
							...(d ?? { kind: 'maintenance' }),
							invoice_ref: e.currentTarget.value
						})}
				/>
			</Stack>
			<Stack gap="xs">
				<Label for={`${uid}-nextkm`}>{t('log_details.next_service_km')}</Label>
				<Input
					id={`${uid}-nextkm`}
					type="number"
					min="0"
					value={d?.next_service_km != null ? String(d.next_service_km) : ''}
					disabled={field.disabled}
					oninput={(e) => {
						const n = Number(e.currentTarget.value.trim());
						if (Number.isFinite(n) && n >= 0) {
							writeDetails(field, { ...(d ?? { kind: 'maintenance' }), next_service_km: n });
						}
					}}
				/>
			</Stack>
		</Grid>
	{:else if activeKind === 'fuel'}
		{@const d = decoded.status === 'ok' && decoded.value.kind === 'fuel' ? decoded.value : null}
		<Grid minimum="card" gap="sm">
			<Stack gap="xs">
				<Label for={`${uid}-liters`}>{t('log_details.fuel_liters')}</Label>
				<Input
					id={`${uid}-liters`}
					type="number"
					min="0"
					step="0.1"
					value={d?.fuel_liters != null ? String(d.fuel_liters) : ''}
					disabled={field.disabled}
					oninput={(e) => {
						const n = Number(e.currentTarget.value.trim());
						if (Number.isFinite(n) && n >= 0) {
							writeDetails(field, { ...(d ?? { kind: 'fuel' }), fuel_liters: n });
						}
					}}
				/>
			</Stack>
			<Stack gap="xs">
				<Label for={`${uid}-station`}>{t('log_details.station_name')}</Label>
				<Input
					id={`${uid}-station`}
					value={d?.station_name ?? ''}
					disabled={field.disabled}
					oninput={(e) =>
						writeDetails(field, {
							...(d ?? { kind: 'fuel' }),
							station_name: e.currentTarget.value
						})}
				/>
			</Stack>
			<Stack gap="xs">
				<Label for={`${uid}-toll`}>{t('log_details.toll_ref')}</Label>
				<Input
					id={`${uid}-toll`}
					value={d?.toll_ref ?? ''}
					disabled={field.disabled}
					oninput={(e) =>
						writeDetails(field, { ...(d ?? { kind: 'fuel' }), toll_ref: e.currentTarget.value })}
				/>
			</Stack>
		</Grid>
	{:else}
		{@const d = decoded.status === 'ok' && decoded.value.kind === 'incident' ? decoded.value : null}
		<Grid minimum="card" gap="sm">
			<Column span="all">
				<Stack gap="xs">
					<Label>{t('log_details.incident_type_label')}</Label>
					<Inline gap="xs">
						{#each ['traffic_summons', 'accident', 'breakdown', 'cargo_damage'] as const as it (it)}
							<Button
								variant={(d?.incident_type ?? 'traffic_summons') === it ? 'secondary' : 'outline'}
								disabled={field.disabled}
								onclick={() =>
									writeDetails(field, { ...(d ?? { kind: 'incident' }), incident_type: it })}
							>
								{t(
									it === 'traffic_summons'
										? 'log_details.incident_summons'
										: it === 'accident'
											? 'log_details.incident_accident'
											: it === 'breakdown'
												? 'log_details.incident_breakdown'
												: 'log_details.incident_cargo'
								)}
							</Button>
						{/each}
					</Inline>
				</Stack>
			</Column>
			<Stack gap="xs">
				<Label for={`${uid}-ref`}>{t('log_details.reference_no')}</Label>
				<Input
					id={`${uid}-ref`}
					value={d?.reference_no ?? ''}
					disabled={field.disabled}
					oninput={(e) =>
						writeDetails(field, {
							...(d ?? { kind: 'incident' }),
							reference_no: e.currentTarget.value
						})}
				/>
			</Stack>
			<Stack gap="xs">
				<Label for={`${uid}-auth`}>{t('log_details.authority_or_insurer')}</Label>
				<Input
					id={`${uid}-auth`}
					value={d?.authority_or_insurer ?? ''}
					disabled={field.disabled}
					oninput={(e) =>
						writeDetails(field, {
							...(d ?? { kind: 'incident' }),
							authority_or_insurer: e.currentTarget.value
						})}
				/>
			</Stack>
			<Stack gap="xs">
				<Label for={`${uid}-demerit`}>{t('log_details.demerit_points')}</Label>
				<Input
					id={`${uid}-demerit`}
					type="number"
					min="0"
					value={d?.demerit_points != null ? String(d.demerit_points) : ''}
					disabled={field.disabled}
					oninput={(e) => {
						const n = Number(e.currentTarget.value.trim());
						if (Number.isFinite(n) && n >= 0) {
							writeDetails(field, {
								...(d ?? { kind: 'incident' }),
								demerit_points: Math.trunc(n)
							});
						}
					}}
				/>
			</Stack>
		</Grid>
	{/if}
{/snippet}

<RecordForm {ctx} {view} subtitle={['kind', 'vehicle_id', 'status']}>
	<Section icon="lucide:clipboard-list" first name="log_core" title={t('section.vehicle_log_core')}>
		<Grid minimum="card">
			<Column span="all">
				<Field {ctx} name="kind" editor={kindSwitcher} />
			</Column>
			{#if !hideVehicle}
				<Field {ctx} name="vehicle_id" />
			{/if}
			<Field {ctx} name="driver_id" />
			<Field {ctx} name="occurred_at" />
			<Field {ctx} name="odometer_km" />
			{#if record !== null}
				<Field {ctx} name="status" />
			{/if}
			{#if activeKind !== 'inspection'}
				<Field {ctx} name="cost" />
			{/if}
			<Column span="all"><Field {ctx} name="summary" /></Column>
		</Grid>
	</Section>
	<Section
		icon="lucide:sliders-horizontal"
		name="log_details"
		title={t('section.vehicle_log_details')}
	>
		<Grid minimum="card">
			<Column span="all">
				<Field {ctx} name="details" editor={detailsEditor} />
			</Column>
			{#if activeKind === 'fuel' || activeKind === 'incident'}
				<Column span="all"><Field {ctx} name="location" /></Column>
			{/if}
			<Column span="all"><Field {ctx} name="attachments" /></Column>
			<Column span="all"><Field {ctx} name="notes" /></Column>
		</Grid>
	</Section>
</RecordForm>
