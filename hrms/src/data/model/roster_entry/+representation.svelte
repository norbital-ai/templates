<script lang="ts">
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Popover,
		Alert,
		Badge,
		Button,
		confirm_action,
		Field,
		FieldControl,
		Form,
		Icon,
		Input,
		Picker,
		RecordShell,
		Section,
		TimeRangeInput,
		use_act,
		use_record_controller,
		type FieldEditor,
		type FieldView,
		type RecordView,
		type Value
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Stack, Surface } from '@norbital-ai/ui/layout';
	import { fork } from '@norbital-ai/ui/effect';
	import { DateTime, Effect } from 'effect';
	import { isIsoDate, isJsonObject, jsonObject } from '../../../lib/foundation.js';
	import { idOf } from '../../../lib/reads.js';
	import { paidPeriods } from '../../../lib/ui/payroll/paid_period.svelte.js';
	import { isHr } from '../../../lib/ui/scopes/hr_viewer.js';
	import {
		clockOf,
		clockStampOf,
		cycleShiftId,
		hoursLabel,
		instantAt,
		intervalOn,
		nextDayOf,
		shiftMinutes,
		workedMinutes,
		type DayClocks,
		type ShiftRow
	} from '../../../lib/ui/roster/month_board.js';
	import { employmentOn } from '../employee_profile/service/person.js';
	import { overtimeStartDay } from './service/roster_workbook.js';

	type EditableInterval = {
		readonly start: string | null;
		readonly end: string | null;
		readonly break_minutes?: number;
		readonly breaks?: readonly { readonly start: string; readonly end: string }[];
	};

	let { view, ctx }: { view: RecordView<'roster_entry'>; ctx: PageContext } = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const paid = paidPeriods(ctx);
	const clock = ctx.clock('day');
	// a team leader or supervisor reads the crew through the schedule outputs, as the Work board does
	const schedule =
		!isHr(ctx) && (ctx.policies.includes('team_leader') || ctx.policies.includes('supervisor'));

	const lockedEmployment = $derived(
		record !== null || (view.mode === 'create' && view.values.employment_id != null)
	);
	const lockedDate = $derived(view.mode === 'create' && view.values.work_date != null);

	const controller = use_record_controller();
	const liveForm = $derived(controller?.current ?? null);
	const initialEmployment = $derived(
		record?.employment_id ??
			(view.mode === 'create' && typeof view.values.employment_id === 'string'
				? view.values.employment_id
				: null)
	);
	const initialDate = $derived(
		record?.work_date ??
			(view.mode === 'create' && typeof view.values.work_date === 'string'
				? view.values.work_date
				: null)
	);
	const employmentId = $derived.by(() => {
		const raw = liveForm?.get('employment_id');
		return typeof raw === 'string' ? raw : initialEmployment;
	});
	const workDate = $derived.by(() => {
		const raw = liveForm?.get('work_date');
		return typeof raw === 'string' ? raw : initialDate;
	});

	const stintQuery = $derived(
		employmentId === null
			? null
			: ctx.query({
					employment: {
						...(schedule ? { output: 'schedule' as const } : {}),
						where: { id: { eq: idOf('employment', employmentId) } },
						fields: ['entity_id', 'employee_number', 'effective_range'],
						limit: 1,
						employee_id: { fields: ['name'] },
						terms: { fields: ['effective_from', 'shift_pattern_id', 'clears'], limit: 10000 }
					},
					// in the same read, so the stint's company is at hand with it
					entity: {
						...(schedule ? { output: 'self_service' as const } : {}),
						fields: ['time_zone', 'settings_code'],
						limit: 10000
					}
				})
	);
	const stint = $derived(stintQuery?.current?.employment.rows[0] ?? null);
	const entityId = $derived(stint?.entity_id ?? null);
	const employeeId = $derived(stint?.employee_id?.id ?? null);
	const company = $derived(
		stintQuery?.current?.entity.rows.find((row) => row.id === entityId) ?? null
	);
	// the company's zone, else its law's, as the kiosk and the importer place times: never the browser's
	const lawQuery = $derived(
		company === null || company.time_zone != null
			? null
			: ctx.query({
					jurisdiction: {
						...(schedule ? { output: 'kiosk' as const } : {}),
						where: { code: { eq: company.settings_code } },
						fields: ['timezone'],
						limit: 1
					}
				})
	);
	type Zone =
		| { readonly _tag: 'unscoped' | 'loading' | 'missing' }
		| { readonly _tag: 'failed'; readonly message: string }
		| { readonly _tag: 'ready'; readonly timeZone: string };
	const zone = $derived.by((): Zone => {
		if (employmentId === null) return { _tag: 'unscoped' };
		const failure = stintQuery?.error ?? lawQuery?.error;
		if (failure != null) return { _tag: 'failed', message: failure.message };
		if (stintQuery?.current === undefined) return { _tag: 'loading' };
		const own = company?.time_zone;
		if (own != null) return { _tag: 'ready', timeZone: own };
		if (lawQuery === null) return { _tag: 'missing' };
		if (lawQuery.current === undefined) return { _tag: 'loading' };
		const law = lawQuery.current.jurisdiction.rows[0]?.timezone;
		return law == null ? { _tag: 'missing' } : { _tag: 'ready', timeZone: law };
	});
	const validDate = $derived(workDate !== null ? (PlainDate.parse(workDate) ?? null) : null);

	const contextQuery = $derived(
		entityId === null || validDate === null || employmentId === null
			? null
			: ctx.query({
					shift_definition: {
						...(schedule ? { output: 'kiosk' as const } : {}),
						where: { entity_id: { eq: entityId } },
						fields: ['code', 'variant'],
						limit: 10000
					},
					shift_pattern: {
						...(schedule ? { output: 'kiosk' as const } : {}),
						where: { entity_id: { eq: entityId } },
						fields: ['pattern', 'effective_range'],
						limit: 10000
					},
					holiday: {
						...(schedule ? { output: 'kiosk' as const } : {}),
						where: {
							entity_id: { eq: entityId },
							published_at: { is_null: false },
							date: { eq: validDate }
						},
						fields: ['date', 'name', 'employee_id'],
						limit: 100
					},
					leave_catalog_entry: {
						...(schedule ? { output: 'kiosk' as const } : {}),
						where: {
							employment_id: { eq: idOf('employment', employmentId) },
							leave_catalog_entry_day: { some: { incurred_on: { eq: validDate } } }
						},
						fields: ['encashment', ...(schedule ? [] : (['catalog_code'] as const))],
						limit: 1000,
						leave_catalog_entry_day: {
							where: { incurred_on: { eq: validDate } },
							fields: ['incurred_on', 'part'],
							limit: 10
						}
					}
				})
	);

	const projected = $derived.by<{
		readonly shift: ShiftRow | null;
		readonly minutes: number | null;
		readonly holidays: readonly string[];
		readonly leave: readonly string[];
	}>(() => {
		if (stint === null || validDate === null || contextQuery?.current === undefined) {
			return { shift: null, minutes: null, holidays: [], leave: [] };
		}
		const agreed = employmentOn(
			{
				stint: jsonObject({ id: stint.id, effective_range: stint.effective_range }),
				terms: (stint.terms ?? []).map(jsonObject),
				parameters: [],
				profile: {},
				dependants: []
			},
			validDate
		).terms;
		const patternId =
			isJsonObject(agreed) && typeof agreed.shift_pattern_id === 'string'
				? agreed.shift_pattern_id
				: null;
		const pattern =
			patternId === null
				? undefined
				: contextQuery.current.shift_pattern.rows.find((row) => String(row.id) === patternId);
		const shiftId = cycleShiftId(pattern, validDate);
		const shift =
			shiftId === null
				? null
				: (contextQuery.current.shift_definition.rows.find((row) => String(row.id) === shiftId) ??
					null);
		const holidays = contextQuery.current.holiday.rows
			.filter((row) => row.employee_id == null || String(row.employee_id) === employeeId)
			.map((row) => row.name);
		const leave = contextQuery.current.leave_catalog_entry.rows
			.filter((row) => row.encashment !== true)
			.map((row) => {
				const parts = [
					...new Set((row.leave_catalog_entry_day ?? []).map((slot) => String(slot.part)))
				];
				const label = schedule ? ctx.t('roster.leave') : row.catalog_code;
				return parts.length < 2 ? `${label} ${parts.join('/')}` : label;
			});
		return { shift, minutes: shiftMinutes(shift ?? undefined), holidays, leave };
	});

	const recordFindings = $derived.by<readonly string[]>(() => {
		const raw = record?.findings;
		if (!Array.isArray(raw)) return [];
		return raw.flatMap((item) => {
			if (!isJsonObject(item)) return [];
			if (typeof item.message === 'string' && item.message !== '') return [item.message];
			if (typeof item.code === 'string' && item.code !== '') return [item.code];
			return [];
		});
	});

	/** The day's shift: the one recorded on it, else the pattern's. It places planned overtime's times. */
	const dayShift = $derived.by<ShiftRow | null>(() => {
		const raw = liveForm?.get('shift_definition_id') ?? record?.shift_definition_id;
		const recorded =
			typeof raw === 'string'
				? contextQuery?.current?.shift_definition.rows.find((row) => String(row.id) === raw)
				: undefined;
		return recorded ?? projected.shift;
	});

	/**
	 * An interval's clock times on the work date: the start on it (planned overtime's on the morning after when it
	 * follows a night shift, as the roster workbook reads it), an end at or before the start the day after.
	 */
	const atClocks = (
		clocks: DayClocks,
		stored: DayClocks,
		forOvertime: boolean,
		timeZone: string
	): DayClocks => {
		const day = validDate ?? String(clock.today);
		const variant = dayShift?.variant;
		const startDay =
			forOvertime &&
			clocks.start !== null &&
			variant?.start_time != null &&
			variant.end_time != null
				? overtimeStartDay(day, clocks.start, {
						start_time: variant.start_time,
						end_time: variant.end_time,
						ends_next_day: variant.ends_next_day === true
					})
				: day;
		return intervalOn(startDay, clocks, timeZone, stored);
	};

	const defaultInterval = (forOvertime: boolean, timeZone: string): EditableInterval => {
		const day = validDate ?? String(clock.today);
		if (!isIsoDate(day)) return { start: null, end: null };
		const variant = dayShift?.variant;
		if (forOvertime) {
			const startClock =
				variant?.day_type === 'WORK' && typeof variant.end_time === 'string'
					? variant.end_time
					: '18:00';
			const startDay = variant?.ends_next_day === true ? nextDayOf(day) : day;
			const start = instantAt(startDay, startClock, timeZone);
			const end =
				start === null
					? null
					: DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(start), { hours: 2 }));
			return { start, end };
		}
		if (
			variant?.day_type === 'WORK' &&
			typeof variant.start_time === 'string' &&
			typeof variant.end_time === 'string'
		) {
			const start = instantAt(day, variant.start_time, timeZone);
			const endDay = variant.ends_next_day === true ? nextDayOf(day) : day;
			const end = instantAt(endDay, variant.end_time, timeZone);
			return { start, end };
		}
		return {
			start: instantAt(day, '09:00', timeZone),
			end: instantAt(day, '18:00', timeZone)
		};
	};

	const parseIntervals = (value: Value): EditableInterval[] => {
		if (!Array.isArray(value)) return [];
		return value.flatMap((item): EditableInterval[] => {
			if (!isJsonObject(item)) return [];
			const breaks = Array.isArray(item.breaks)
				? item.breaks.flatMap((span) =>
						isJsonObject(span) && typeof span.start === 'string' && typeof span.end === 'string'
							? [{ start: span.start, end: span.end }]
							: []
					)
				: undefined;
			return [
				{
					start: typeof item.start === 'string' ? item.start : null,
					end: typeof item.end === 'string' ? item.end : null,
					...(typeof item.break_minutes === 'number' ? { break_minutes: item.break_minutes } : {}),
					...(breaks !== undefined && breaks.length > 0 ? { breaks } : {})
				}
			];
		});
	};

	const serializeIntervals = (items: readonly EditableInterval[], allowOpenEnd: boolean): Value =>
		items.map((item) => ({
			start: item.start,
			...(item.end !== null ? { end: item.end } : allowOpenEnd ? { end: null } : {}),
			...(item.break_minutes !== undefined ? { break_minutes: item.break_minutes } : {}),
			...(item.breaks !== undefined && item.breaks.length > 0 ? { breaks: item.breaks } : {})
		}));

	const intervalLabel = (item: EditableInterval, timeZone: string): string => {
		const start = item.start === null ? '—' : clockStampOf(item.start, timeZone);
		const end =
			item.end === null ? ctx.t('roster.interval_open') : clockStampOf(item.end, timeZone);
		const mins =
			item.start !== null
				? workedMinutes([
						{
							start: item.start,
							end: item.end,
							break_minutes: item.break_minutes ?? null,
							breaks: item.breaks ?? null
						}
					])
				: null;
		const parts = [`${start} → ${end}`];
		if (mins !== null) parts.push(hoursLabel(mins));
		if (item.break_minutes != null && item.break_minutes > 0) parts.push(`${item.break_minutes}m`);
		return parts.join(' · ');
	};

	const shiftScheduleText = (shift: ShiftRow): string => {
		const variant = shift.variant;
		if (variant.day_type !== 'WORK') return variant.day_type;
		const pieces: string[] = [];
		if (variant.start_time != null && variant.end_time != null) {
			pieces.push(
				`${variant.start_time}–${variant.end_time}${variant.ends_next_day === true ? ' (+1d)' : ''}`
			);
		} else if (variant.untimed_hours != null) {
			pieces.push(`${variant.untimed_hours}h`);
		}
		const mins = shiftMinutes(shift);
		if (mins !== null && mins > 0) pieces.push(hoursLabel(mins));
		return pieces.join(' · ');
	};

	const consentSummaryOf = (value: Value): string => {
		if (!isJsonObject(value)) return ctx.t('roster.consent_none');
		const ref =
			typeof value.reference === 'string' && value.reference !== '' ? value.reference : null;
		return ref === null
			? ctx.t('roster.consent_recorded')
			: `${ctx.t('roster.consent_recorded')} · ${ref}`;
	};

	// the day's delete as the record's permissions read it: direct, or held for approval
	const deletion = $derived(liveForm?.capabilities?.delete);
	const removal = use_act(ctx);
	function remove() {
		if (record === null || removal.pending) return;
		const target = { id: record.id, revision: record.revision };
		const question = paid.question(
			[{ day: record.work_date, entity: entityId }],
			record.payroll_run_id != null
		);
		const body = [
			ctx.t('roster.delete_day_body'),
			...(deletion?.proposal === true ? [ctx.t('roster.delete_day_held')] : []),
			...(question ? [question.body] : [])
		].join(' ');
		fork(
			confirm_action({
				title: ctx.t('roster.delete_day_title'),
				body,
				confirm_label: ctx.t('roster.delete_day'),
				destructive: true
			}).pipe(
				Effect.tap((proceed) =>
					Effect.sync(() => {
						if (proceed)
							removal.run(ctx.act({ 'roster_entry.delete': [{ target }] }), {
								then: (outcome) => {
									if (outcome.kind === 'committed') history.back();
								}
							});
					})
				)
			)
		);
	}
</script>

{#snippet deleteAction()}{#if record !== null && (deletion?.allowed === true || deletion?.proposal === true)}<Button
			variant="destructive"
			disabled={removal.pending}
			onclick={remove}
		>
			{ctx.t('roster.delete_day')}
		</Button>{/if}{/snippet}

<!-- the crew member the day is for, to a viewer who may not open their employment -->
{#snippet crewMember()}
	<span class="text-sm">
		{stint === null ? '—' : `${stint.employee_number} · ${stint.employee_id?.name ?? '—'}`}
	</span>
{/snippet}

{#snippet shiftEditor(field: FieldEditor)}
	<Picker
		{ctx}
		of="shift_definition"
		id={field.id}
		{...entityId === null ? {} : { where: { entity_id: { eq: entityId } } }}
		value={typeof field.value === 'string' ? field.value : null}
		disabled={field.disabled}
		invalid={field.error !== undefined}
		on_change={(next) => field.on_change(next)}
	/>
{/snippet}

{#snippet zoneUnready()}
	<p class="text-sm text-muted-foreground" role="status">
		{zone._tag === 'failed'
			? zone.message
			: zone._tag === 'missing'
				? ctx.t('kiosk.station_unavailable')
				: zone._tag === 'unscoped'
					? ctx.t('roster.intervals_none')
					: ctx.t('component.loading')}
	</p>
{/snippet}

{#snippet intervalEditor(field: FieldEditor, forOvertime: boolean)}
	{#if zone._tag === 'ready'}
		{@render zonedIntervalEditor(field, forOvertime, zone.timeZone)}
	{:else}
		{@render zoneUnready()}
	{/if}
{/snippet}

{#snippet zonedIntervalEditor(field: FieldEditor, forOvertime: boolean, timeZone: string)}
	{@const items = parseIntervals(field.value)}
	{@const allowOpenEnd = !forOvertime}
	{@const commit = (next: readonly EditableInterval[]) =>
		field.on_change(next.length === 0 ? [] : serializeIntervals(next, allowOpenEnd))}
	<Stack gap="sm">
		{#if items.length === 0}
			<p class="text-sm text-muted-foreground">{ctx.t('roster.intervals_none')}</p>
		{:else}
			{#each items as item, index (index)}
				{@const minutes =
					item.start === null
						? null
						: workedMinutes([
								{
									start: item.start,
									end: item.end,
									break_minutes: item.break_minutes ?? null,
									breaks: item.breaks ?? null
								}
							])}
				<Surface tone="subtle" padding="sm" radius="control">
					<div class="grid gap-3 sm:grid-cols-[1fr_7rem_auto] sm:items-end">
						<FieldControl id={`${field.id}-${index}-range`} label={ctx.t('roster.interval_range')}>
							<Cluster gap="sm" align="center">
								<TimeRangeInput
									{ctx}
									of="time"
									precision="minute"
									id={`${field.id}-${index}-range`}
									value={{
										start: clockOf(item.start, timeZone),
										end: clockOf(item.end, timeZone)
									}}
									disabled={field.disabled}
									on_change={(next) => {
										const clocks = {
											start:
												isJsonObject(next) && typeof next.start === 'string' ? next.start : null,
											end: isJsonObject(next) && typeof next.end === 'string' ? next.end : null
										};
										const { start, end } = atClocks(clocks, item, forOvertime, timeZone);
										commit(items.map((row, i) => (i === index ? { ...row, start, end } : row)));
									}}
								/>
								{#if minutes !== null}
									<span class="text-meta tabular-nums" data-interval-hours>
										{hoursLabel(minutes)}
									</span>
								{/if}
							</Cluster>
						</FieldControl>
						<FieldControl id={`${field.id}-${index}-break`} label={ctx.t('roster.interval_break')}>
							<Input
								id={`${field.id}-${index}-break`}
								type="number"
								min="0"
								step="1"
								value={item.break_minutes === undefined ? '' : String(item.break_minutes)}
								disabled={field.disabled}
								oninput={(event) => {
									const raw = event.currentTarget.value.trim();
									const parsed = raw === '' ? undefined : Number(raw);
									const break_minutes =
										parsed !== undefined && Number.isFinite(parsed) && parsed >= 0
											? parsed
											: undefined;
									commit(
										items.map((row, i) => {
											if (i !== index) return row;
											const { break_minutes: _dropped, ...rest } = row;
											return break_minutes === undefined ? rest : { ...rest, break_minutes };
										})
									);
								}}
							/>
						</FieldControl>
						<Button
							size="icon"
							variant="outline"
							aria-label={ctx.t('roster.interval_remove')}
							hint={ctx.t('roster.interval_remove')}
							disabled={field.disabled}
							onclick={() => commit(items.filter((_, i) => i !== index))}
						>
							<Icon name="lucide:x" class="size-4" />
						</Button>
					</div>
				</Surface>
			{/each}
		{/if}
		<div>
			<Button
				variant="outline"
				disabled={field.disabled}
				onclick={() => commit([...items, defaultInterval(forOvertime, timeZone)])}
			>
				<Icon name="lucide:plus" class="size-4" />
				{ctx.t('roster.interval_add')}
			</Button>
		</div>
	</Stack>
{/snippet}

{#snippet intervalView(field: FieldView)}
	{@const items = parseIntervals(field.value)}
	{#if items.length === 0}
		<span class="text-sm text-muted-foreground">{ctx.t('roster.intervals_none')}</span>
	{:else if zone._tag !== 'ready'}
		{@render zoneUnready()}
	{:else}
		<Stack gap="xs">
			{#each items as item, index (index)}
				<span class="text-sm tabular-nums">{intervalLabel(item, zone.timeZone)}</span>
			{/each}
		</Stack>
	{/if}
{/snippet}

{#snippet plannedOvertimeEditor(field: FieldEditor)}
	{@render intervalEditor(field, true)}
{/snippet}

{#snippet actualWorkedEditor(field: FieldEditor)}
	{@render intervalEditor(field, false)}
{/snippet}

<RecordShell
	{ctx}
	of="roster_entry"
	mode={view.mode}
	footer_actions={deleteAction}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
>
	{#snippet trailing()}<span
			class="inline-flex size-8 shrink-0 pointer-coarse:size-11"
			aria-live="polite"
		>
			{#if record !== null && recordFindings.length > 0}
				<Popover.Root>
					<Popover.Trigger
						class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent text-tone-warning-text"
						aria-label={ctx.t('roster.findings')}
						title={ctx.t('roster.findings')}
					>
						<Icon name="lucide:triangle-alert" class="size-4" />
					</Popover.Trigger>
					<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
						<Alert.Root variant="warning" size="sm">
							<Icon name="lucide:triangle-alert" class="size-4" />
							<Alert.Title>{ctx.t('roster.findings')}</Alert.Title>
							<Alert.Description>
								<ul class="list-disc pl-4">
									{#each recordFindings as message (message)}
										<li>{message}</li>
									{/each}
								</ul>
							</Alert.Description>
						</Alert.Root>
					</Popover.Content>
				</Popover.Root>
			{/if}
		</span>{/snippet}
	<Form
		{ctx}
		of="roster_entry"
		mode={view.mode === 'create' ? 'create' : 'update'}
		size="content"
		{...record === null
			? { values: view.mode === 'create' ? view.values : {} }
			: { id: record.id, record }}
		confirm={paid.confirm(() => record?.payroll_run_id != null, ['work_date'])}
	>
		{#snippet children(form)}
			{@const consentVal = form.get('consent')}
			{@const hasConsent = isJsonObject(consentVal)}
			<Stack gap="lg">
				{#if employmentId !== null && validDate !== null}
					<Surface tone="subtle" padding="sm" radius="control">
						<Stack gap="xs">
							<span class="text-micro font-medium text-muted-foreground">
								{ctx.t('roster.projected_schedule')}
							</span>
							<Cluster gap="sm" align="center">
								{#if projected.shift !== null}
									<Badge variant="outline">{projected.shift.code}</Badge>
									<span class="text-sm tabular-nums text-foreground">
										{shiftScheduleText(projected.shift)}
									</span>
								{:else}
									<span class="text-sm text-muted-foreground">
										{ctx.t('roster.projected_none')}
									</span>
								{/if}
								{#each projected.holidays as holiday (holiday)}
									<Badge variant="warning">{ctx.t('roster.public_holiday')}: {holiday}</Badge>
								{/each}
								{#each projected.leave as leaveItem (leaveItem)}
									<Badge variant="info">{ctx.t('roster.leave')}: {leaveItem}</Badge>
								{/each}
							</Cluster>
						</Stack>
					</Surface>
				{/if}

				<Grid minimum="compact">
					<Field
						{ctx}
						name="employment_id"
						disabled={lockedEmployment}
						{...schedule && lockedEmployment ? { editor: crewMember, view: crewMember } : {}}
					/>
					<Field {ctx} name="work_date" disabled={lockedDate} />
					<Field {ctx} name="shift_definition_id" editor={shiftEditor} />
					<Field {ctx} name="overtime_as_time_off" />
				</Grid>

				<Field
					{ctx}
					name="planned_overtime_intervals"
					editor={plannedOvertimeEditor}
					view={intervalView}
				/>
				<Field
					{ctx}
					name="actual_worked_intervals"
					editor={actualWorkedEditor}
					view={intervalView}
				/>

				{#if !schedule}<Section
						name="roster_consent"
						title={ctx.t('roster.consent_section')}
						icon="lucide:file-check"
						default_open={hasConsent}
						summary={consentSummaryOf(consentVal)}
					>
						<Field {ctx} name="consent" label={ctx.t('roster.consent_section')} />
					</Section>{/if}
			</Stack>
		{/snippet}
	</Form>
</RecordShell>
