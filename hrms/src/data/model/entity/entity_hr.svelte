<script lang="ts">
	/**
	 * HR view of a company: its plain fields and, beside them, what changes by date (pay methods and the statutory
	 * parameters its law declares), plus pay groups, shifts, shift patterns, and holidays.
	 */
	import { id_of, Instant, type Id } from '@norbital-ai/fuselage';
	import type { PageContext, RecordView } from '@norbital-ai/fuselage/page';
	import { Clock, Effect, Schema } from 'effect';
	import {
		Badge,
		Button,
		Combobox,
		confirm_action,
		Field,
		FieldControl,
		Form,
		Icon,
		label,
		Picker,
		RecordShell,
		Section,
		Sheet,
		Table,
		Tabs,
		type ComboboxOption,
		type FieldEditor
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Stack } from '@norbital-ai/ui/layout';
	import { Day, JsonObject, factRows, mayHold } from '../../../service/dated/io.js';
	import { factWrites, factsOf, type Fact } from '../../../service/dated/+service.js';
	import { jsonObject } from '../../../service/foundation/+service.js';
	import DatedFacts from '../../../lib/ui/dated/dated_facts.svelte';
	import { declaredParameters } from '../../../lib/ui/dated/parameter_facts.js';
	import { pageLaws } from '../../../lib/ui/law.svelte.js';
	import { paidPeriods, undatedChanges } from '../../../lib/ui/payroll/paid_period.svelte.js';
	import { scheduleSummary } from '../../../lib/ui/payroll/schedule_summary.js';

	type HrEntityPolicies =
		'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval';

	let {
		view,
		ctx
	}: { view: RecordView<'entity', HrEntityPolicies>; ctx: PageContext<HrEntityPolicies> } =
		$props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	/** The record of this company being added from one of its tabs: its create opens with the company set. */
	let adding = $state<'pay_group' | 'shift_definition' | 'shift_pattern' | 'holiday' | null>(null);
	const t: PageContext['t'] = (key, vars) => ctx.t(key, vars);
	const clock = ctx.clock('day');
	const paid = paidPeriods(ctx);
	const accessCtx = $derived(ctx.for('hr_manager'));
	const canManageAccess = $derived(accessCtx !== null);
	const changeCtx = $derived(
		ctx.with({
			create: ['entity_change'],
			update: ['entity_change'],
			delete: ['entity_change']
		})
	);
	const holidayUpdateCtx = $derived(ctx.with({ update: ['holiday'] }));
	const canCreateHoliday = $derived(ctx.with({ create: ['holiday'] }) !== null);
	const canCreatePayGroup = $derived(ctx.with({ create: ['pay_group'] }) !== null);
	const canCreateShift = $derived(ctx.with({ create: ['shift_definition'] }) !== null);
	const canCreateShiftPattern = $derived(ctx.with({ create: ['shift_pattern'] }) !== null);
	/** Publishes the selected days still drafts, asking first when one falls in a paid period. */
	const publish = (ids: readonly Id<'holiday'>[]) =>
		Effect.gen(function* () {
			if (holidayUpdateCtx === null) return;
			const drafts = (yield* holidayUpdateCtx.query.holiday({
				name: 'row',
				where: { id: { in: [...ids] }, published_at: { is_null: true } },
				limit: ids.length
			})).rows;
			if (drafts.length === 0) return;
			const question = paid.question(
				drafts.map((row) => ({ day: row.date, entity: row.entity_id }))
			);
			if (question && !(yield* confirm_action(question))) return;
			const at = Instant.fromEpochMillis(yield* Clock.currentTimeMillis);
			return yield* holidayUpdateCtx.update.holiday(
				drafts.map((row) => ({
					target: { id: row.id, revision: row.revision },
					set: { published_at: at }
				}))
			);
		});
	const laws = pageLaws(ctx, () => (record === null ? [] : [record.settings_code]));
	const jurisdictions = ctx.query.jurisdiction({
		name: 'default',
		order_by: { name: 'asc' },
		// fuselage-check:allow page-read-limit -- the laws of the countries the workspace serves, every one a choice
		limit: 1000
	});
	const zones = Intl.supportedValuesOf('timeZone').map((value) => ({
		value,
		label: value,
		keywords: value.replace(/[_/]/g, ' ')
	}));
	/** The fields picked from a list: the workspace's laws by name, the zones the platform knows. */
	const choices = $derived<Record<string, readonly ComboboxOption[]>>({
		settings_code: (jurisdictions.current?.rows ?? []).map((row) => ({
			value: row.code,
			label: row.name,
			description: row.code
		})),
		time_zone: zones
	});
	const changes = $derived(
		record == null
			? null
			: ctx.query.entity_change({
					name: 'row',
					where: { entity_id: { eq: record.id } },
					// fuselage-check:allow page-read-limit -- one company's dated changes, every one on its timeline
					limit: 10000
				})
	);
	const assignments = $derived(
		record == null || accessCtx === null
			? null
			: accessCtx.query.entity_hr_controller({
					name: 'default',
					where: { entity_id: { eq: record.id } },
					// fuselage-check:allow page-read-limit -- the few people named for one company, every one listed
					limit: 1000,
					omit: ['entity_id']
				})
	);
	const isConfidential = $derived(record?.confidential === true);
	const storedAssignments = $derived(assignments?.current?.rows ?? []);
	let controllerDraft = $state<readonly Id<'sys_user'>[] | null>(null);
	const assignedUserIds = $derived(
		controllerDraft ??
			storedAssignments.flatMap((row) => (row.user_id === null ? [] : [row.user_id.id]))
	);
	// only the people named: the picker searches the rest
	const named = $derived.by(() => {
		if (accessCtx === null || assignedUserIds.length === 0) return null;
		// fuselage-check:allow page-read-waterfall -- the names are of the people assigned and of those just picked, not saved yet
		return accessCtx.query.sys_user({
			name: 'default',
			where: { id: { in: [...assignedUserIds] } },
			omit: ['telegram', 'slack', 'discord', 'preferences'],
			limit: assignedUserIds.length
		});
	});
	const userById = $derived(new Map((named?.current?.rows ?? []).map((u) => [u.id, u] as const)));
	const addController = (next: Id<'sys_user'> | null) => {
		if (next === null || assignedUserIds.includes(next)) return;
		controllerDraft = [...assignedUserIds, next];
	};
	const removeController = (id: Id<'sys_user'>) => {
		controllerDraft = assignedUserIds.filter((item) => item !== id);
	};
	const rows = $derived((changes?.current?.rows ?? []).map(jsonObject));
	const shape = { fields: [], record: 'statutory_parameters', keyed: ['pay_methods'] };
	const PayMethods = Schema.Struct({
		overtime_hour_basis: mayHold(Schema.Literals(['STATUTORY', 'CONTRACT_WEEKLY'])),
		rest_day_hourly_multiplier: mayHold(Schema.Number),
		night_differential_basis: mayHold(Schema.Literals(['WORKED', 'CLOCK_SPAN', 'WHOLE_NIGHT'])),
		contribution_split: mayHold(Schema.Literals(['EVEN', 'FIRST_RUN'])),
		health_billing: mayHold(Schema.Literals(['CURRENT', 'ARREARS'])),
		benefit_exclusion: mayHold(Schema.Literals(['POOLED', 'EXCESS_TAXED'])),
		paid_leave: mayHold(Schema.Array(Schema.String))
	});
	const Changes = Schema.Struct({
		pay_methods: mayHold(PayMethods),
		statutory_parameters: mayHold(JsonObject),
		clears: mayHold(Schema.Array(Schema.String))
	});
	const changeRows = factRows(
		'entity_change',
		Schema.Struct({ entity_id: id_of('entity'), effective_from: Day, ...Changes.fields }),
		Changes
	);
	let draft = $state<readonly Fact[] | null>(null);
	const facts = $derived(draft ?? factsOf(rows, shape));
	const fields = $derived(ctx.ui.kinds.catalog?.['entity_change']?.fields ?? {});
	// each pay method is a fact of its own
	const methods = $derived(
		fields['pay_methods']?.kind === 'object' ? fields['pay_methods'].fields : {}
	);
	// a parameter is the one the company's law declares on the fact's own day
	const declared = (day: string) =>
		declaredParameters(
			laws.on(record?.settings_code, day === '' ? clock.today : day)?.settings
				.entity_statutory_parameters
		);
	const names = $derived([
		...Object.keys(methods).map((key) => ({
			value: `pay_methods.${key}`,
			label: label(ctx, 'entity_change', `pay_methods.${key}`)
		})),
		...Object.entries(declared(clock.today)).map(([value, { label }]) => ({ value, label }))
	]);
	const kindOf = (fact: Fact) => {
		const method = fact.name.startsWith('pay_methods.')
			? methods[fact.name.slice('pay_methods.'.length)]
			: undefined;
		return method === undefined ? declared(fact.from)[fact.name] : { kind: method };
	};
	/** The company's dated rows as edited, as their writes take them. */
	const dated = $derived(
		record === null || draft === null
			? null
			: factWrites(rows, draft, { entity_id: record.id }, shape)
	);
	const typed = $derived(dated === null ? null : changeRows(dated));
	const problems = () =>
		typed?.unfinished === true ? [{ field: 'entity_change', message: t('dated.unfinished') }] : [];
	const writes = () => {
		if (record === null) return [];
		const changed =
			typed === null || changeCtx === null
				? []
				: [
						changeCtx.create.entity_change(typed.create),
						changeCtx.update.entity_change(typed.update),
						changeCtx.delete.entity_change(typed.delete)
					];
		if (controllerDraft === null || accessCtx === null) return changed;
		const nextDraft = controllerDraft;
		const existingByUser = new Map(
			storedAssignments.flatMap((row) =>
				row.user_id === null ? [] : ([[row.user_id.id, row]] as const)
			)
		);
		return [
			...changed,
			accessCtx.create.entity_hr_controller(
				nextDraft
					.filter((uid) => !existingByUser.has(uid))
					.map((user_id) => ({ entity_id: record.id, user_id }))
			),
			accessCtx.delete.entity_hr_controller(
				storedAssignments
					.filter((row) => row.user_id !== null && !nextDraft.includes(row.user_id.id))
					.map((row) => ({ target: { id: row.id, revision: row.revision } }))
			)
		];
	};
</script>

{#snippet choice(field: FieldEditor)}
	{@const value = typeof field.value === 'string' ? field.value : null}
	<Combobox
		id={field.id}
		{value}
		options={choices[field.name] ?? []}
		{...value === null ? {} : { display: value }}
		clearable={field.kind.optional === true}
		disabled={field.disabled}
		invalid={field.error !== undefined}
		on_change={(next) => field.on_change(next)}
	/>
{/snippet}

{#snippet general()}
	<Form
		{ctx}
		of="entity"
		mode={view.mode}
		{...record === null
			? { values: view.mode === 'create' ? view.values : {} }
			: {
					id: record.id,
					record,
					confirm: (edited) =>
						paid.question([
							...(dated?.dates ?? []).map((day) => ({
								day,
								entity: record.id,
								onwards: true as const
							})),
							...undatedChanges(edited, ['settings_code', 'time_zone'], [record.id])
						])
				}}
		{writes}
		validate={problems}
		on_reset={() => {
			draft = null;
			controllerDraft = null;
		}}
		on_outcome={(outcome) => {
			if (outcome.kind !== 'committed') return;
			draft = null;
			controllerDraft = null;
			if (record) return;
			const created = outcome.records.find((row) => row.model === 'entity');
			if (created) ctx.open('entity', created.id);
		}}
	>
		{#snippet children(form)}
			{@const canEdit =
				view.mode !== 'view' && form.mode !== 'view' && !form.spec.readonly && canManageAccess}
			<Stack gap="md">
				{#if isConfidential}
					<Cluster gap="xs">
						<Badge variant="destructive">{t('entity.confidential_badge')}</Badge>
						<span class="text-meta">{t('entity.confidential_locked_hint')}</span>
					</Cluster>
				{/if}
				<Grid minimum="compact">
					{#each ['code', 'name', 'settings_code', 'representative_name', 'registered_address', 'time_zone', 'true_as_of', 'late_notice_minutes', 'late_notice_policies'] as name (name)}<Field
							{ctx}
							{name}
							{...choices[name] === undefined ? {} : { editor: choice }}
						/>{/each}
					{#if canManageAccess}
						<Field {ctx} name="confidential" />
					{/if}
					<Field {ctx} name="bank" />
				</Grid>
				{#if record && accessCtx !== null}
					<Section
						name="entity_hr_controllers"
						icon="lucide:user-check"
						title={t('entity.hr_controllers_title')}
						hint={t('entity.hr_controllers_hint')}
						collapsible={false}
					>
						<Stack gap="sm">
							{#if assignedUserIds.length === 0}
								<p class="text-meta">{t('entity.hr_controllers_empty')}</p>
							{:else}
								<Cluster gap="xs">
									{#each assignedUserIds as uid (uid)}
										{@const assigned = userById.get(uid)}
										{@const storedUser = storedAssignments.find(
											(r) => r.user_id?.id === uid
										)?.user_id}
										{@const displayName =
											assigned?.name ||
											storedUser?.name ||
											assigned?.email ||
											storedUser?.email ||
											uid}
										{@const displayEmail = assigned?.email || storedUser?.email || ''}
										<Badge variant="outline">
											<span>
												{displayName}{displayEmail && displayEmail !== displayName
													? ` · ${displayEmail}`
													: ''}
											</span>
											{#if canEdit}
												<Button
													variant="ghost"
													size="icon"
													aria-label={t('entity.hr_controllers_remove', { name: displayName })}
													onclick={() => removeController(uid)}
												>
													<Icon name="lucide:x" class="size-3.5" />
												</Button>
											{/if}
										</Badge>
									{/each}
								</Cluster>
							{/if}
							{#if canEdit}
								<FieldControl id="entity-add-hr-controller" label={t('entity.hr_controllers_add')}>
									<Picker
										ctx={accessCtx}
										of="sys_user"
										id="entity-add-hr-controller"
										label={['name', 'email']}
										{...assignedUserIds.length === 0
											? {}
											: { where: { not: { id: { in: [...assignedUserIds] } } } }}
										value={null}
										on_change={addController}
									/>
								</FieldControl>
							{/if}
						</Stack>
					</Section>
				{/if}
				{#if record}
					<Section
						name="entity_dated"
						icon="lucide:calendar-clock"
						title={t('dated.title')}
						hint={t('dated.hint')}
						collapsible={false}
					>
						<DatedFacts
							{ctx}
							id="entity-facts"
							of="entity_change"
							{facts}
							base={factsOf(rows, shape)}
							{names}
							{kindOf}
							onchange={(next) => (draft = next)}
						/>
					</Section>
				{/if}
			</Stack>{/snippet}
	</Form>
{/snippet}

{#snippet holidaysTab()}
	{#if record}
		<Table
			{ctx}
			of="holiday"
			key="entity-holidays"
			where={{ entity_id: { eq: record.id } }}
			order_by={{ date: 'asc' }}
			toolbar={{
				title: t('app.settings.holidays'),
				new: canCreateHoliday ? () => (adding = 'holiday') : false,
				actions:
					holidayUpdateCtx !== null
						? [
								{
									icon: 'lucide:calendar-check',
									name: t('calendar.publish'),
									description: t('calendar.publish_description'),
									requires_selection: true,
									run: publish
								}
							]
						: []
			}}
			columns={[
				'date',
				'name',
				'employee_id',
				{ field: 'published_at', label: t('calendar.published') }
			]}
		/>
	{/if}
{/snippet}

{#snippet payGroupsTab()}
	{#if record}
		<Table
			{ctx}
			of="pay_group"
			key="entity-pay-groups"
			where={{ entity_id: { eq: record.id } }}
			order_by={{ name: 'asc' }}
			toolbar={{
				title: t('entity.tab_pay_groups'),
				new: canCreatePayGroup ? () => (adding = 'pay_group') : false
			}}
			columns={['name', { field: 'payment_schedule', cell: schedule }]}
		/>
	{/if}
{/snippet}

{#snippet schedule({ value }: { value: unknown })}{scheduleSummary(ctx, value)}{/snippet}

{#snippet shiftsTab()}
	{#if record}
		<Table
			{ctx}
			of="shift_definition"
			key="entity-shifts"
			where={{ entity_id: { eq: record.id } }}
			order_by={{ code: 'asc' }}
			toolbar={{
				title: t('entity.tab_shifts'),
				new: canCreateShift ? () => (adding = 'shift_definition') : false
			}}
			columns={['code', 'name', 'effective_range']}
		/>
	{/if}
{/snippet}

{#snippet shiftPatternsTab()}
	{#if record}
		<Table
			{ctx}
			of="shift_pattern"
			key="entity-shift-patterns"
			where={{ entity_id: { eq: record.id } }}
			order_by={{ code: 'asc' }}
			toolbar={{
				title: t('entity.tab_shift_patterns'),
				new: canCreateShiftPattern ? () => (adding = 'shift_pattern') : false
			}}
			columns={['code', 'name', 'effective_range']}
		/>
	{/if}
{/snippet}

<RecordShell
	{ctx}
	of="entity"
	mode={view.mode}
	{...record === null ? { values: view.mode === 'create' ? view.values : {} } : { id: record.id }}
>
	{#if record === null}
		{@render general()}
	{:else}
		<Tabs
			tabs={[
				{ name: 'general', title: t('person.tab_general'), body: general },
				{ name: 'pay_groups', title: t('entity.tab_pay_groups'), body: payGroupsTab },
				{ name: 'shifts', title: t('entity.tab_shifts'), body: shiftsTab },
				{ name: 'shift_patterns', title: t('entity.tab_shift_patterns'), body: shiftPatternsTab },
				{ name: 'holidays', title: t('entity.tab_holidays'), body: holidaysTab }
			]}
		/>
	{/if}
</RecordShell>
{#if adding !== null && record}
	{@const values = { entity_id: record.id }}
	{@const done = () => (adding = null)}
	<Sheet open on_open_change={(open) => !open && done()} title={t(`models.${adding}.singular`)}>
		{#if adding === 'pay_group'}
			<RecordShell {ctx} of="pay_group" mode="create" {values} on_done={done} />
		{:else if adding === 'shift_definition'}
			<RecordShell {ctx} of="shift_definition" mode="create" {values} on_done={done} />
		{:else if adding === 'shift_pattern'}
			<RecordShell {ctx} of="shift_pattern" mode="create" {values} on_done={done} />
		{:else}
			<RecordShell {ctx} of="holiday" mode="create" {values} on_done={done} />
		{/if}
	</Sheet>
{/if}
