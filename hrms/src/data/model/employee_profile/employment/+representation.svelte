<script lang="ts">
	/**
	 * One stint of a person with one company, as its own record: its number, its days, the service credited to it, its
	 * dated life events and, once it has a last day, the exit answers. HR works on a stint from the person's Contract
	 * tab, where these answers sit on its line of time and the stint is moved or deleted.
	 */
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import {
		Editor,
		Field,
		FieldControl,
		Form,
		RecordShell,
		Show,
		value_object,
		type FieldEditor,
		type FieldView,
		type FormProps
	} from '@norbital-ai/ui';
	import { Grid, Stack } from '@norbital-ai/ui/layout';
	import { paidPeriods } from '../../../../lib/ui/payroll/paid_period.svelte.js';

	let { view, ctx }: { view: ModelRecordView<'employment'>; ctx: ModelPageContext<'employment'> } =
		$props();
	const mode = $derived(
		ctx.match({
			hr: ['admin', 'manager', 'entity_hr_controller', 'hr_controller', 'hr_manager', '$approval'],
			limited: ['requester', 'supervisor', 'team_leader']
		})
	);
	const t: PageContext['t'] = (key, vars) => ctx.t(key, vars);
	const paid = paidPeriods({ t: ctx.t, query: () => (mode.kind === 'hr' ? mode.ctx.query : null) });
	const dayOf = (range: unknown, end: 'from' | 'to') =>
		value_object(range) && range[end] != null ? String(range[end]).slice(0, 10) : null;
	const eventDays = (row: { readonly [field: string]: unknown }) =>
		(Array.isArray(row['events']) ? row['events'] : []).flatMap((event) =>
			value_object(event) && typeof event.on === 'string' ? [event.on] : []
		);
	/** A last day set, moved or cleared in a paid period, or a life event changed in one, amends it: HR is asked first. */
	const confirm: NonNullable<FormProps['confirm']> = ({ values, before }) =>
		paid.question(
			[values, before].flatMap((row) => [
				...(dayOf(values['effective_range'], 'to') === dayOf(before['effective_range'], 'to')
					? []
					: [
							{
								day: dayOf(row['effective_range'], 'to'),
								entity: row['entity_id'],
								onwards: true as const
							}
						]),
				...(JSON.stringify(values['events'] ?? []) !== JSON.stringify(before['events'] ?? [])
					? eventDays(row).map((day) => ({ day, entity: row['entity_id'] }))
					: [])
			])
		);
</script>

{#snippet lastDay(field: FieldEditor)}<Editor
		{ctx}
		id={field.id}
		name="last_day"
		kind={{ kind: 'date', optional: true }}
		value={dayOf(field.value, 'to')}
		disabled={field.disabled}
		on_change={(next) =>
			field.on_change({ ...(value_object(field.value) ? field.value : {}), to: next ?? null })}
	/>{/snippet}

{#snippet lastDayShown(field: FieldView)}<Show
		{ctx}
		readonly
		id={field.id}
		name="last_day"
		kind={{ kind: 'date', optional: true }}
		value={dayOf(field.value, 'to')}
	/>{/snippet}

{#if mode.kind === 'hr'}
	{@const hrView = view.for(mode.ctx)}
	{@const hrCtx = mode.ctx}
	{@const record = hrView.mode === 'create' ? null : hrView.record}
	<RecordShell
		ctx={hrCtx}
		of="employment"
		mode={hrView.mode}
		{...record === null
			? { values: hrView.mode === 'create' ? hrView.values : {} }
			: { id: record.id }}
	>
		{#if record === null}
			<Form
				ctx={hrCtx}
				of="employment"
				mode="create"
				values={hrView.mode === 'create' ? hrView.values : {}}
			/>
		{:else}
			<Form ctx={hrCtx} of="employment" mode="update" id={record.id} {record} {confirm}>
				{#snippet children(form)}
					{@const range = form.get('effective_range') ?? record.effective_range}
					{@const firstDay = dayOf(range, 'from')}
					{@const hasLastDay = dayOf(range, 'to') !== null}
					<Stack gap="md">
						<Grid minimum="compact">
							{#each ['employee_id', 'entity_id', 'employee_number'] as name (name)}<Field
									ctx={hrCtx}
									{name}
								/>{/each}
							<FieldControl id="employment-first-day" label={t('person.first_day')} readonly>
								<Show
									ctx={hrCtx}
									readonly
									id="employment-first-day"
									name="first_day"
									kind={{ kind: 'date' }}
									value={firstDay}
								/>
							</FieldControl>
							<Field
								ctx={hrCtx}
								name="effective_range"
								label={t('contract.last_working_day')}
								editor={lastDay}
								view={lastDayShown}
							/>
							<Field ctx={hrCtx} name="service_started_on" />
							{#if hasLastDay}<Field ctx={hrCtx} name="ending" />{/if}
						</Grid>
						<Field ctx={hrCtx} name="events" />
					</Stack>
				{/snippet}
			</Form>
		{/if}
	</RecordShell>
{:else}
	{@const limView = view.for(mode.ctx)}
	{@const limCtx = mode.ctx}
	{#if limView.mode !== 'create'}
		<RecordShell ctx={limCtx} of="employment" mode="view" id={limView.record.id}>
			<Form
				ctx={limCtx}
				of="employment"
				mode="view"
				id={limView.record.id}
				record={limView.record}
				readonly
			>
				{#snippet children()}
					<Grid minimum="compact">
						{#each ['employee_id', 'entity_id', 'employee_number', 'effective_range'] as name (name)}<Field
								ctx={limCtx}
								{name}
							/>{/each}
					</Grid>
				{/snippet}
			</Form>
		</RecordShell>
	{/if}
{/if}
