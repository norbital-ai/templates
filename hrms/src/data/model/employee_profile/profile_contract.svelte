<script lang="ts">
	/**
	 * The Contract tab: the person's employment over time. Each stint is its own line of time, newest first: the day the
	 * person joined with the first terms, each later change of them, life events and the last day. A stint's own answers
	 * sit on that line too: its number, credited service and life events under the day joined, its exit answers under the
	 * last day. What begins a stint (a hire, a rehire, a transfer) and what ends one start here. The one Save stores the
	 * terms and the stint's answers together.
	 */
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Editor,
		FieldControl,
		Form,
		Sheet,
		Show,
		enum_text,
		label,
		type FormProps,
		type Value
	} from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
	import { Cluster, Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import type { DatedEntry } from '../../../lib/ui/dated/dated_facts.svelte';
	import { paidPeriods, paidQuestion } from '../../../lib/ui/payroll/paid_period.svelte.js';
	import DatedFamily from '../../../lib/ui/person/dated_family.svelte';
	import { datedFamily } from '../../../lib/ui/person/dated_family.svelte.js';
	import DeleteButton from '../../../lib/ui/person/delete_button.svelte';
	import type { PersonRead, StintRow } from '../../../lib/ui/person/person_read.svelte.js';
	import { mayWrite } from '../../../lib/ui/scopes/may_write.js';
	import { saved } from '../../../lib/ui/person/save.js';
	import StintEnd from '../../../lib/ui/person/stint_end.svelte';
	import StintEventsEditor from '../../../lib/ui/person/stint_events_editor.svelte';
	import StintStart from '../../../lib/ui/person/stint_start.svelte';

	let {
		ctx,
		person,
		read
	}: { ctx: PageContext; person: Id<'employee_profile'>; read: PersonRead } = $props();
	const t: PageContext['t'] = (key, vars) => ctx.t(key, vars);
	const clock = ctx.clock('day');
	const paid = paidPeriods(ctx);
	const family = datedFamily(ctx, 'contract_terms', read);
	const kinds = $derived(ctx.ui.kinds.catalog?.employment?.fields ?? {});
	let starting = $state<{ from: StintRow | null } | null>(null);
	let ending = $state<StintRow | null>(null);
	// what the viewer may do here: an employee opens their own contract only to read it
	const mayHire = $derived(mayWrite(ctx, 'employment', 'create'));
	const mayMove = $derived(mayWrite(ctx, 'employment', 'update'));
	const mayDelete = $derived(mayWrite(ctx, 'employment', 'delete'));
	const open = (stint: StintRow) => (stint.effective_range.to ?? clock.today) >= clock.today;
	/** Someone with a stint that has not ended is hired already. */
	const employed = $derived(read.stints.some(open));

	/** A stint's own answers, each shown as a field of its line of time. */
	type Answer =
		| 'employee_number'
		| 'service_started_on'
		| 'events'
		| 'exit_ground'
		| 'encash_leave'
		| 'final_pay_due_on'
		| 'reason';
	const HELP = {
		service_started_on: 'models.employment.help.service_started_on',
		events: 'models.employment.help.events',
		exit_ground: 'models.employment.help.exit_ground',
		encash_leave: 'models.employment.help.encash_leave',
		final_pay_due_on: 'models.employment.help.final_pay_due_on',
		reason: 'models.employment.help.reason'
	} as const;
	/** The answers as edited, by stint: the one Save stores them with the terms. */
	let answers = $state<Record<string, Record<string, Value>>>({});
	const answer = (stint: StintRow, name: Answer): Value =>
		answers[stint.id]?.[name] !== undefined
			? (answers[stint.id]?.[name] ?? null)
			: (stint[name] ?? null);
	const put = (stint: StintRow, name: Answer | 'effective_range', value: Value) =>
		(answers = { ...answers, [stint.id]: { ...answers[stint.id], [name]: value } });
	const lastDay = (stint: StintRow) => {
		const range = answers[stint.id]?.['effective_range'];
		return range !== undefined && range !== null && typeof range === 'object' && 'to' in range
			? range.to == null
				? null
				: String(range.to)
			: (stint.effective_range.to ?? null);
	};
	const eventDays = (value: Value | undefined) =>
		(Array.isArray(value) ? value : []).flatMap((event) =>
			event !== null && typeof event === 'object' && 'on' in event && typeof event.on === 'string'
				? [event.on]
				: []
		);
	const acts = () => {
		const rows = read.stints.flatMap((stint) => {
			const set = answers[stint.id];
			return set === undefined || Object.keys(set).length === 0
				? []
				: [{ target: { id: stint.id, revision: stint.revision }, set }];
		});
		return { ...family.acts(), ...(rows.length === 0 ? {} : { 'employment.update': rows }) };
	};
	/** A last day or a life event set, moved or cleared in a paid period amends it: HR is asked first. */
	const confirm: NonNullable<FormProps['confirm']> = () =>
		family.confirm() ??
		(read.stints.some((stint) => {
			const set = answers[stint.id];
			if (set === undefined) return false;
			const days = [
				...('effective_range' in set ? [stint.effective_range.to ?? null, lastDay(stint)] : []),
				...('events' in set ? [...eventDays(stint.events), ...eventDays(set['events'])] : [])
			];
			return days.some((day) => day !== null && paid.covers(day, stint.entity_id));
		})
			? paidQuestion(ctx.t)
			: null);

	type MoveState =
		| null
		| { readonly _tag: 'editing'; readonly stint: StintRow; readonly firstDay: PlainDate | null }
		| { readonly _tag: 'saving'; readonly stint: StintRow; readonly firstDay: PlainDate };
	let moveState = $state<MoveState>(null);
	/** The first day moves in one write: the stint carries its first terms and statutory parameters along. */
	function move() {
		if (moveState === null || moveState._tag !== 'editing' || moveState.firstDay === null) return;
		const { stint, firstDay: day } = moveState;
		const range = { from: day, to: stint.effective_range.to ?? null };
		moveState = { _tag: 'saving', stint, firstDay: day };
		fork(
			saved(
				ctx,
				paid.covers(stint.effective_range.from, stint.entity_id) ||
					paid.covers(day, stint.entity_id),
				() =>
					ctx.act({
						'employment.update': [
							{
								target: { id: stint.id, revision: stint.revision },
								set: { effective_range: range }
							}
						]
					})
			).pipe(
				Effect.tap((done) => Effect.sync(() => done && (moveState = null))),
				Effect.ensuring(
					Effect.sync(() => {
						if (moveState?._tag === 'saving') moveState = { _tag: 'editing', stint, firstDay: day };
					})
				)
			)
		);
	}

	const entriesOf = (stint: StintRow): readonly DatedEntry[] => [
		...(stint.effective_range.to == null
			? []
			: [
					{
						key: `${stint.id}-left`,
						on: stint.effective_range.to,
						line: [
							t('contract.last_working_day'),
							...(stint.exit_ground == null
								? []
								: [
										label(
											ctx,
											'employment',
											`exit_ground.${stint.exit_ground}`,
											enum_text(stint.exit_ground)
										)
									])
						],
						expands: true
					}
				]),
		...(stint.events ?? []).map((event, index) => ({
			key: `${stint.id}-event-${index}`,
			on: event.on,
			line: [enum_text(event.kind)]
		}))
	];
</script>

{#snippet answerField(stint: StintRow, name: Answer, viewing: boolean)}
	{@const kind = kinds[name]}
	{@const id = `stint-${stint.id}-${name}`}
	{#if kind !== undefined}
		<FieldControl
			{id}
			label={label(ctx, 'employment', name)}
			{...name === 'employee_number' ? {} : { help: t(HELP[name]) }}
			readonly={viewing}
		>
			{#if name === 'events'}
				<StintEventsEditor
					{ctx}
					{id}
					value={answer(stint, name)}
					disabled={viewing}
					law={family.lawOn(stint, '')}
					on_change={(next) => put(stint, name, next)}
				/>
			{:else if viewing}
				<Show {ctx} readonly {id} {name} {kind} value={answer(stint, name)} />
			{:else}
				<Editor
					{ctx}
					{id}
					{name}
					{kind}
					value={answer(stint, name)}
					on_change={(next) => put(stint, name, next ?? null)}
				/>
			{/if}
		</FieldControl>
	{/if}
{/snippet}

{#snippet stintActions(stint: StintRow)}
	{#if open(stint)}
		{#if mayHire}<Button variant="outline" onclick={() => (starting = { from: stint })}>
				{t('contract.transfer')}
			</Button>{/if}
		{#if mayMove}<Button variant="outline" onclick={() => (ending = stint)}>
				{t('contract.terminate')}
			</Button>{/if}
	{/if}
{/snippet}

<!-- under the day the person joined: the stint's own answers, and what moves or deletes the stint -->
{#snippet joined(stint: StintRow, change: { on: string; first: boolean; viewing: boolean })}
	{#if change.first}
		<Stack gap="md">
			<Grid minimum="compact">
				{@render answerField(stint, 'employee_number', change.viewing)}
				{@render answerField(stint, 'service_started_on', change.viewing)}
				<Column span="all">{@render answerField(stint, 'events', change.viewing)}</Column>
			</Grid>
			{#if !change.viewing}
				<Cluster gap="xs" justify="end">
					{#if mayMove}<Button
							variant="outline"
							onclick={() => {
								moveState = { _tag: 'editing', stint, firstDay: stint.effective_range.from };
							}}
						>
							{t('person.move_first_day')}
						</Button>{/if}
					{#if mayDelete}<DeleteButton
							{ctx}
							label={t('person.delete_stint')}
							title={t('person.delete_stint_title')}
							body={t('person.delete_stint_body')}
							act={() =>
								ctx.act({
									'employment.delete': [{ target: { id: stint.id, revision: stint.revision } }]
								})}
						/>{/if}
				</Cluster>
			{/if}
		</Stack>
	{/if}
{/snippet}

<!-- under the last day: the exit answers; clearing the day cancels the exit -->
{#snippet left(stint: StintRow, _entry: DatedEntry, viewing: boolean)}
	<Grid minimum="compact">
		{#if !viewing}
			<FieldControl id="stint-{stint.id}-last-day" label={t('contract.last_working_day')}>
				<Editor
					{ctx}
					id="stint-{stint.id}-last-day"
					name="last_day"
					kind={{ kind: 'date', optional: true }}
					value={lastDay(stint)}
					on_change={(next) =>
						put(stint, 'effective_range', {
							from: stint.effective_range.from,
							to: next == null ? null : String(next)
						})}
				/>
			</FieldControl>
		{/if}
		{@render answerField(stint, 'exit_ground', viewing)}
		{@render answerField(stint, 'encash_leave', viewing)}
		{@render answerField(stint, 'final_pay_due_on', viewing)}
		<Column span="all">{@render answerField(stint, 'reason', viewing)}</Column>
	</Grid>
{/snippet}

<Form
	{ctx}
	of="employee_profile"
	id={person}
	fields={[]}
	{acts}
	{confirm}
	on_outcome={(outcome) => {
		if (outcome.kind !== 'committed') return;
		family.reset();
		answers = {};
	}}
	on_reset={() => {
		family.reset();
		answers = {};
	}}
>
	{#snippet children()}
		<Stack gap="md">
			{#if !read.loading && !employed}
				<Cluster gap="sm" align="center" justify="between">
					<span class="text-meta">{t('person.not_employed_today')}</span>
					{#if mayHire}<Button variant="outline" onclick={() => (starting = { from: null })}>
							{read.stints.length > 0 ? t('person.rehire') : t('person.hire')}
						</Button>{/if}
				</Cluster>
			{/if}
			{#if read.loading || read.stints.length > 0}
				<DatedFamily
					{ctx}
					{family}
					{read}
					{stintActions}
					{entriesOf}
					firstLabel={t('person.joined')}
					fixedFirst
					extra={joined}
					entryBody={left}
				/>
			{/if}
		</Stack>
	{/snippet}
</Form>
{#if starting !== null}
	<StintStart {ctx} {person} {read} from={starting.from} onclose={() => (starting = null)} />
{/if}
{#if ending !== null}
	<StintEnd {ctx} stint={ending} onclose={() => (ending = null)} />
{/if}
<Sheet
	open={moveState !== null}
	on_open_change={(next) => !next && moveState?._tag !== 'saving' && (moveState = null)}
	title={t('person.move_first_day')}
>
	{#if moveState !== null}
		{@const active = moveState}
		<Stack gap="md">
			<p class="text-sm text-muted-foreground">{t('person.move_first_day_help')}</p>
			<FieldControl id="stint-first-day" label={t('person.first_day')}>
				<Editor
					{ctx}
					id="stint-first-day"
					name="first_day"
					kind={{ kind: 'date' }}
					value={active.firstDay}
					disabled={active._tag === 'saving'}
					on_change={(next) => {
						if (moveState?._tag === 'editing')
							moveState = {
								...moveState,
								firstDay: next == null ? null : PlainDate.unsafe(String(next))
							};
					}}
				/>
			</FieldControl>
			<Cluster gap="sm" justify="end">
				<Button
					variant="outline"
					disabled={active._tag === 'saving'}
					onclick={() => (moveState = null)}
				>
					{t('component.cancel')}
				</Button>
				<Button disabled={active._tag === 'saving' || active.firstDay === null} onclick={move}>
					{t('person.save')}
				</Button>
			</Cluster>
		</Stack>
	{/if}
</Sheet>
