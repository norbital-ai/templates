<script lang="ts">
	import { id_of, input_schema, PlainDate, type Row } from '@norbital-ai/fuselage';
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Cluster, Column, Grid, Inline } from '@norbital-ai/ui/layout';
	import {
		Alert,
		Button,
		Checkbox,
		Editor,
		Field,
		FieldControl,
		type FieldEditor,
		Icon,
		Input,
		Label,
		Picker,
		RecordForm,
		Section,
		SegmentedControl,
		Textarea,
		use_act,
		use_record_controller
	} from '@norbital-ai/ui';
	import { Option, Result, Schema } from 'effect';
	import BesideEvidence from '../../../../lib/beside-evidence.svelte';
	import { VEHICLE_LOG_DETAILS } from '../../../custom_field/vehicle_log_details/shape.js';

	type LogKind = 'inspection' | 'maintenance' | 'fuel' | 'incident';
	type Details = NonNullable<Row<'vehicle_logs'>['details']>;
	const detailsCodec = input_schema(VEHICLE_LOG_DETAILS);
	const isDetails = (value: unknown): value is Details => Schema.is(detailsCodec)(value);
	type DecodedDetails =
		| { readonly status: 'empty' }
		| { readonly status: 'ok'; readonly value: Details }
		| { readonly status: 'error'; readonly message: string };

	let {
		view,
		ctx
	}: { view: ModelRecordView<'vehicle_logs'>; ctx: ModelPageContext<'vehicle_logs'> } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const uid = $props.id();
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const hideVehicle = $derived(view.mode === 'create' && view.values.vehicle_id != null);
	const opsCtx = $derived(ctx.for('fleet_operations', 'fleet_configuration'));
	const move = use_act(ctx);

	const scopedVehicle = $derived.by(() => {
		const raw =
			liveForm?.get('vehicle_id') ??
			record?.vehicle_id ??
			(view.mode === 'create' ? view.values.vehicle_id : null);
		if (typeof raw !== 'string') return null;
		return Option.getOrNull(Schema.decodeUnknownOption(id_of('vehicles'))(raw));
	});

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

	function setKind(next: LogKind): void {
		liveForm?.set('kind', next);
		liveForm?.set('details', null);
	}

	const results = $derived([
		{ value: 'pass' as const, label: t('log_details.result_pass') },
		{ value: 'minor_defect' as const, label: t('log_details.result_minor') },
		{ value: 'critical_defect' as const, label: t('log_details.result_critical') }
	]);
	const services = $derived([
		{ value: 'preventive' as const, label: t('log_details.service_preventive') },
		{ value: 'corrective' as const, label: t('log_details.service_corrective') },
		{ value: 'tyre' as const, label: t('log_details.service_tyre') },
		{ value: 'body' as const, label: t('log_details.service_body') },
		{ value: 'statutory_inspection' as const, label: t('log_details.service_statutory') }
	]);
	const incidents = $derived([
		{ value: 'traffic_summons' as const, label: t('log_details.incident_summons') },
		{ value: 'accident' as const, label: t('log_details.incident_accident') },
		{ value: 'breakdown' as const, label: t('log_details.incident_breakdown') },
		{ value: 'cargo_damage' as const, label: t('log_details.incident_cargo') }
	]);

	function readDetails(val: unknown): DecodedDetails {
		if (val == null) return { status: 'empty' };
		if (isDetails(val)) return { status: 'ok', value: val };
		const decoded = Schema.decodeUnknownResult(detailsCodec)(val);
		return { status: 'error', message: Result.isFailure(decoded) ? decoded.failure.message : '' };
	}

	function writeDetails(field: FieldEditor, next: Details): void {
		const clean: Record<string, string | number | boolean | null> = {};
		for (const [k, v] of Object.entries(next)) {
			if (v !== undefined) clean[k] = v;
		}
		field.on_change(clean);
	}

	function transitionTo(next: 'in_progress' | 'completed' | 'waived'): void {
		if (record === null || opsCtx === null) return;
		move.run(
			opsCtx.update.vehicle_logs([
				{ target: { id: record.id, revision: record.revision }, set: { status: next } }
			])
		);
	}
</script>

{#snippet logActions()}
	{#if record !== null && opsCtx !== null && (record.status === 'open' || record.status === 'in_progress')}
		<Cluster gap="xs" align="center">
			{#if record.status === 'open' && record.kind === 'maintenance'}
				<Button
					variant="outline"
					disabled={move.pending}
					onclick={() => transitionTo('in_progress')}
				>
					<Icon name="lucide:wrench" class="size-3.5" />
					{t('logs.action_start')}
				</Button>
			{/if}
			<Button variant="brand" disabled={move.pending} onclick={() => transitionTo('completed')}>
				<Icon name="lucide:check" class="size-3.5" />
				{t('logs.action_complete')}
			</Button>
			<Button variant="outline" disabled={move.pending} onclick={() => transitionTo('waived')}>
				{t('logs.action_waive')}
			</Button>
		</Cluster>
	{/if}
{/snippet}

{#snippet routeEditor(field: FieldEditor)}
	<Picker
		{ctx}
		of="routes"
		id={field.id}
		{...scopedVehicle === null ? {} : { where: { vehicle_id: { eq: scopedVehicle } } }}
		value={typeof field.value === 'string' ? field.value : null}
		disabled={field.disabled}
		invalid={field.error !== undefined}
		on_change={(next) => field.on_change(next)}
	/>
{/snippet}

{#snippet kindSwitcher(field: FieldEditor)}
	<SegmentedControl
		label={t('models.vehicle_logs.fields.kind')}
		options={kindOptions}
		value={activeKind}
		on_change={setKind}
		disabled={field.disabled}
	/>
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
		<Grid minimum="compact" gap="sm">
			<FieldControl id={`${uid}-result`} label={t('log_details.inspection_result')}>
				<SegmentedControl
					id={`${uid}-result`}
					label={t('log_details.inspection_result')}
					options={results}
					value={d?.inspection_result ?? undefined}
					on_change={(next) =>
						writeDetails(field, { ...(d ?? { kind: 'inspection' }), inspection_result: next })}
					disabled={field.disabled}
				/>
			</FieldControl>
			<Cluster gap="md" align="center">
				<Inline gap="xs" align="center">
					<Checkbox
						id={`${uid}-tires`}
						checked={d?.tires_ok === true}
						disabled={field.disabled}
						on_checked_change={(v) =>
							writeDetails(field, { ...(d ?? { kind: 'inspection' }), tires_ok: Boolean(v) })}
					/>
					<Label for={`${uid}-tires`}>{t('log_details.tires_ok')}</Label>
				</Inline>
				<Inline gap="xs" align="center">
					<Checkbox
						id={`${uid}-brakes`}
						checked={d?.brakes_ok === true}
						disabled={field.disabled}
						on_checked_change={(v) =>
							writeDetails(field, { ...(d ?? { kind: 'inspection' }), brakes_ok: Boolean(v) })}
					/>
					<Label for={`${uid}-brakes`}>{t('log_details.brakes_ok')}</Label>
				</Inline>
				<Inline gap="xs" align="center">
					<Checkbox
						id={`${uid}-lights`}
						checked={d?.lights_ok === true}
						disabled={field.disabled}
						on_checked_change={(v) =>
							writeDetails(field, { ...(d ?? { kind: 'inspection' }), lights_ok: Boolean(v) })}
					/>
					<Label for={`${uid}-lights`}>{t('log_details.lights_ok')}</Label>
				</Inline>
				<Inline gap="xs" align="center">
					<Checkbox
						id={`${uid}-fluids`}
						checked={d?.fluids_ok === true}
						disabled={field.disabled}
						on_checked_change={(v) =>
							writeDetails(field, { ...(d ?? { kind: 'inspection' }), fluids_ok: Boolean(v) })}
					/>
					<Label for={`${uid}-fluids`}>{t('log_details.fluids_ok')}</Label>
				</Inline>
			</Cluster>
			<Column span="all">
				<FieldControl id={`${uid}-defect`} label={t('log_details.defect_notes')}>
					<Textarea
						id={`${uid}-defect`}
						rows={3}
						value={d?.defect_notes ?? ''}
						disabled={field.disabled}
						oninput={(e) =>
							writeDetails(field, {
								...(d ?? { kind: 'inspection' }),
								defect_notes: e.currentTarget.value
							})}
					/>
				</FieldControl>
			</Column>
		</Grid>
	{:else if activeKind === 'maintenance'}
		{@const d =
			decoded.status === 'ok' && decoded.value.kind === 'maintenance' ? decoded.value : null}
		<Grid minimum="compact" gap="sm">
			<Column span="all">
				<FieldControl id={`${uid}-service-type`} label={t('log_details.service_type_label')}>
					<SegmentedControl
						id={`${uid}-service-type`}
						label={t('log_details.service_type_label')}
						options={services}
						value={d?.service_type ?? undefined}
						on_change={(next) =>
							writeDetails(field, { ...(d ?? { kind: 'maintenance' }), service_type: next })}
						disabled={field.disabled}
					/>
				</FieldControl>
			</Column>
			<FieldControl id={`${uid}-vendor`} label={t('log_details.vendor_name')}>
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
			</FieldControl>
			<FieldControl id={`${uid}-inv`} label={t('log_details.invoice_ref')}>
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
			</FieldControl>
			<FieldControl id={`${uid}-nextkm`} label={t('log_details.next_service_km')}>
				<Editor
					{ctx}
					id={`${uid}-nextkm`}
					name="next_service_km"
					kind={{ kind: 'number', min: 0 }}
					value={d?.next_service_km ?? null}
					disabled={field.disabled}
					on_change={(next) =>
						writeDetails(field, {
							...(d ?? { kind: 'maintenance' }),
							next_service_km: typeof next === 'number' ? next : null
						})}
				/>
			</FieldControl>
			<FieldControl id={`${uid}-nextdate`} label={t('log_details.next_service_date')}>
				<Editor
					{ctx}
					id={`${uid}-nextdate`}
					name="next_service_date"
					kind={{ kind: 'date' }}
					value={d?.next_service_date ?? null}
					disabled={field.disabled}
					on_change={(next) =>
						writeDetails(field, {
							...(d ?? { kind: 'maintenance' }),
							next_service_date: typeof next === 'string' ? PlainDate.unsafe(next) : null
						})}
				/>
			</FieldControl>
		</Grid>
	{:else if activeKind === 'fuel'}
		{@const d = decoded.status === 'ok' && decoded.value.kind === 'fuel' ? decoded.value : null}
		<Grid minimum="compact" gap="sm">
			<FieldControl id={`${uid}-liters`} label={t('log_details.fuel_liters')}>
				<Editor
					{ctx}
					id={`${uid}-liters`}
					name="fuel_liters"
					kind={{ kind: 'number', min: 0 }}
					value={d?.fuel_liters ?? null}
					disabled={field.disabled}
					on_change={(next) =>
						writeDetails(field, {
							...(d ?? { kind: 'fuel' }),
							fuel_liters: typeof next === 'number' ? next : null
						})}
				/>
			</FieldControl>
			<FieldControl id={`${uid}-station`} label={t('log_details.station_name')}>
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
			</FieldControl>
			<FieldControl id={`${uid}-toll`} label={t('log_details.toll_ref')}>
				<Input
					id={`${uid}-toll`}
					value={d?.toll_ref ?? ''}
					disabled={field.disabled}
					oninput={(e) =>
						writeDetails(field, { ...(d ?? { kind: 'fuel' }), toll_ref: e.currentTarget.value })}
				/>
			</FieldControl>
		</Grid>
	{:else}
		{@const d = decoded.status === 'ok' && decoded.value.kind === 'incident' ? decoded.value : null}
		<Grid minimum="compact" gap="sm">
			<Column span="all">
				<FieldControl id={`${uid}-incident-type`} label={t('log_details.incident_type_label')}>
					<SegmentedControl
						id={`${uid}-incident-type`}
						label={t('log_details.incident_type_label')}
						options={incidents}
						value={d?.incident_type ?? undefined}
						on_change={(next) =>
							writeDetails(field, { ...(d ?? { kind: 'incident' }), incident_type: next })}
						disabled={field.disabled}
					/>
				</FieldControl>
			</Column>
			<FieldControl id={`${uid}-ref`} label={t('log_details.reference_no')}>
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
			</FieldControl>
			<FieldControl id={`${uid}-auth`} label={t('log_details.authority_or_insurer')}>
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
			</FieldControl>
			<FieldControl id={`${uid}-demerit`} label={t('log_details.demerit_points')}>
				<Editor
					{ctx}
					id={`${uid}-demerit`}
					name="demerit_points"
					kind={{ kind: 'int', min: 0 }}
					value={d?.demerit_points ?? null}
					disabled={field.disabled}
					on_change={(next) =>
						writeDetails(field, {
							...(d ?? { kind: 'incident' }),
							demerit_points: typeof next === 'number' ? Math.trunc(next) : null
						})}
				/>
			</FieldControl>
		</Grid>
	{/if}
{/snippet}

{#snippet coreFields()}
	<Grid minimum="compact">
		<Column span="all">
			<Field {ctx} name="kind" editor={kindSwitcher} />
		</Column>
		{#if !hideVehicle}
			<Field {ctx} name="vehicle_id" />
		{/if}
		<Field {ctx} name="odometer_km" />
		{#if activeKind !== 'inspection'}
			<Field {ctx} name="cost" />
		{/if}
		{#if record !== null}
			<Field {ctx} name="status" />
		{/if}
		<Field {ctx} name="occurred_at" />
		<Field {ctx} name="driver_id" />
		<Field {ctx} name="route_id" editor={routeEditor} />
		<Column span="all"><Field {ctx} name="summary" /></Column>
	</Grid>
{/snippet}

{#snippet detailFields()}
	<Grid minimum="compact">
		<Column span="all">
			<Field {ctx} name="details" editor={detailsEditor} />
		</Column>
		<Column span="all"><Field {ctx} name="attachments" /></Column>
		<Column span="all"><Field {ctx} name="notes" /></Column>
		{#if activeKind === 'fuel' || activeKind === 'incident'}
			<Column span="all"><Field {ctx} name="location" /></Column>
		{/if}
	</Grid>
{/snippet}

<RecordForm {ctx} {view} subtitle={['kind', 'vehicle_id', 'status']} actions={logActions}>
	<BesideEvidence
		{ctx}
		files={record?.attachments ?? []}
		labels={[t('section.vehicle_log_core'), t('models.vehicle_logs.fields.attachments')]}
	>
		{#if opsCtx === null && record !== null}
			<Section
				icon="lucide:sliders-horizontal"
				first
				name="log_details"
				title={t('section.vehicle_log_details')}
			>
				{@render detailFields()}
			</Section>
			<Section
				icon="lucide:clipboard-list"
				name="log_core"
				title={t('section.vehicle_log_core')}
				default_open={false}
				summary={record.summary || t(`models.vehicle_logs.fields.kind.${activeKind}`)}
			>
				{@render coreFields()}
			</Section>
		{:else}
			<Section
				icon="lucide:clipboard-list"
				first
				name="log_core"
				title={t('section.vehicle_log_core')}
			>
				{@render coreFields()}
			</Section>
			<Section
				icon="lucide:sliders-horizontal"
				name="log_details"
				title={t('section.vehicle_log_details')}
			>
				{@render detailFields()}
			</Section>
		{/if}
	</BesideEvidence>
</RecordForm>
