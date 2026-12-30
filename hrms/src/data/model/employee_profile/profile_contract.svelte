<script lang="ts">
	/**
	 * The Contract tab: the person's employment over time. Each stint is its own line of time, newest first: the day the
	 * person joined with the first terms, each later change of them, life events and the last day. A stint's own answers
	 * sit on that line too: its number, credited service and life events under the day joined; under the last day how it
	 * ended, an exit with its answers or a transfer to the stint that continues it. What begins a stint (a hire, a
	 * rehire, a transfer) and what ends one start here. The one Save stores the terms and the stint's answers together.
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
		use_act,
		type FormProps,
		type Value
	} from '@norbital-ai/ui';
	import { Cluster, Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import { Option, Schema } from 'effect';
	import { Day, mayHold } from '../../../service/dated/io.js';
	import type { DatedEntry } from '../../../lib/ui/dated/dated_facts.svelte';
	import { asked } from '../../../lib/ui/asked.js';
	import { paidPeriods } from '../../../lib/ui/payroll/paid_period.svelte.js';
	import DatedFamily from '../../../lib/ui/person/dated_family.svelte';
	import { datedFamily } from '../../../lib/ui/person/dated_family.svelte.js';
	import DeleteButton from '../../../lib/ui/person/delete_button.svelte';
	import ExitAnswers from '../../../lib/ui/person/exit_answers.svelte';
	import type { PersonRead, StintRow } from '../../../lib/ui/person/person_read.svelte.js';
	import StintEnd from '../../../lib/ui/person/stint_end.svelte';
	import StintEventsEditor from '../../../lib/ui/person/stint_events_editor.svelte';
	import StintStart from '../../../lib/ui/person/stint_start.svelte';

	let {
		ctx,
		person,
		read
	}: {
		ctx: PageContext<
			'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
		>;
		person: Id<'employee_profile'>;
		read: PersonRead;
	} = $props();
	const t: PageContext['t'] = (key, vars) => ctx.t(key, vars);
	const clock = ctx.clock('day');
	const paid = paidPeriods(ctx);
	const family = datedFamily(ctx, 'contract_terms', read);
	const kinds = $derived(ctx.ui.kinds.catalog?.employment?.fields ?? {});
	let starting = $state<{ from: StintRow | null } | null>(null);
	let ending = $state<StintRow | null>(null);
	// what the viewer may do here: an employee opens their own contract only to read it
	const hireCtx = $derived(ctx.with({ create: ['employment'], update: ['employment'] }));
	const moveCtx = $derived(ctx.with({ update: ['employment'] }));
	const deleteCtx = $derived(ctx.with({ delete: ['employment'], update: ['employment'] }));
	const mayHire = $derived(hireCtx !== null);
	const mayMove = $derived(moveCtx !== null);
	const mayDelete = $derived(deleteCtx !== null);
	const open = (stint: StintRow) => (stint.effective_range.to ?? clock.today) >= clock.today;
	/** Someone with a stint that has not ended is hired already. */
	const employed = $derived(read.stints.some(open));

	/** A stint's own answers, each shown as a field of its line of time. */
	type Answer = 'employee_number' | 'service_started_on' | 'events';
	const HELP = {
		service_started_on: 'models.employment.help.service_started_on',
		events: 'models.employment.help.events'
	} as const;
	type Exit = Extract<NonNullable<StintRow['ending']>, { kind: 'exit' }>;
	/** The answers as edited, by stint: the one Save stores them with the terms. An exit's are its `ending`, whole. */
	let answers = $state<
		Record<string, { [name in Answer | 'effective_range']?: Value } & { ending?: Exit }>
	>({});
	const answer = (stint: StintRow, name: Answer): Value =>
		answers[stint.id]?.[name] !== undefined
			? (answers[stint.id]?.[name] ?? null)
			: (stint[name] ?? null);
	const put = (stint: StintRow, name: Answer | 'effective_range', value: Value) =>
		(answers = { ...answers, [stint.id]: { ...answers[stint.id], [name]: value } });
	/** The stint's exit as edited, where it ended in one. */
	const exitOf = (stint: StintRow): Exit | null =>
		answers[stint.id]?.ending ?? (stint.ending?.kind === 'exit' ? stint.ending : null);
	/** The stint that ended in this one: the stint a transfer left, or an exit whose loans were opened again here. */
	const endedIn = (stint: StintRow) =>
		read.stints.find(
			({ ending }) =>
				ending != null && (ending.kind === 'transfer' ? ending.to : ending.loans_to) === stint.id
		);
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
	/** A stint's answers as its write takes them: one still being typed (an event with no day) does not read. */
	const answered = Schema.decodeUnknownOption(
		Schema.Struct({
			employee_number: Schema.optionalKey(Schema.String),
			service_started_on: mayHold(Day),
			events: mayHold(
				Schema.Array(
					Schema.Struct({
						kind: Schema.String,
						on: Day,
						opened_on: mayHold(Day),
						ended_on: mayHold(Day),
						allocated_days: mayHold(Schema.Int)
					})
				)
			),
			effective_range: Schema.optionalKey(Schema.Struct({ from: Day, to: Schema.NullOr(Day) }))
		})
	);
	const typed = $derived(
		read.stints.map((stint) => {
			const { ending, ...rest } = answers[stint.id] ?? {};
			return { stint, ending, rest: answered(rest, { onExcessProperty: 'error' }) };
		})
	);
	const problems = () => [
		...family.problems(),
		...(typed.some(({ rest }) => Option.isNone(rest))
			? [{ field: 'employment', message: t('dated.unfinished') }]
			: [])
	];
	const writes = () => {
		if (moveCtx === null) return family.writes();
		const rows = typed.flatMap(({ stint, ending, rest }) => {
			if (Option.isNone(rest)) return [];
			// a last day cleared cancels the exit: its answers go with it
			const set = {
				...rest.value,
				...(ending === undefined || lastDay(stint) === null ? {} : { ending })
			};
			return Object.keys(set).length === 0
				? []
				: [{ target: { id: stint.id, revision: stint.revision }, set }];
		});
		return [...family.writes(), moveCtx.update.employment(rows)];
	};
	/** A last day or a life event set, moved or cleared in a paid period amends it: HR is asked first. */
	const confirm: NonNullable<FormProps['confirm']> = () =>
		paid.question([
			...family.changes(),
			...read.stints.flatMap((stint) => {
				const set = answers[stint.id];
				if (set === undefined) return [];
				const entity = stint.entity_id;
				return [
					...('effective_range' in set
						? [stint.effective_range.to ?? null, lastDay(stint)].map((day) => ({
								day,
								entity,
								onwards: true as const
							}))
						: []),
					...('events' in set
						? [...eventDays(stint.events), ...eventDays(set['events'])].map((day) => ({
								day,
								entity
							}))
						: [])
				];
			})
		]);

	let moved = $state<{ readonly stint: StintRow; readonly firstDay: PlainDate | null } | null>(
		null
	);
	const moving = use_act(ctx);
	/** The first day moves in one write: the stint carries its first terms and statutory parameters along. */
	function move() {
		if (moved === null || moved.firstDay === null || moveCtx === null) return;
		const { stint, firstDay } = moved;
		const { from, to = null } = stint.effective_range;
		const since = [from, firstDay].map((day) => ({
			day,
			entity: stint.entity_id,
			onwards: true as const
		}));
		const updater = moveCtx;
		asked(paid.question(since), () =>
			moving.run(
				updater.update.employment([
					{
						target: { id: stint.id, revision: stint.revision },
						set: { effective_range: { from: firstDay, to } }
					}
				]),
				{
					then: (outcome) => {
						if (outcome.kind === 'committed') moved = null;
					}
				}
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
							...(stint.ending?.kind === 'transfer'
								? [t('contract.transferred')]
								: stint.ending?.ground == null
									? []
									: [
											label(
												ctx,
												'employment',
												`ending.ground.${stint.ending.ground}`,
												enum_text(stint.ending.ground)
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
							onclick={() => (moved = { stint, firstDay: stint.effective_range.from })}
						>
							{t('person.move_first_day')}
						</Button>{/if}
					{#if deleteCtx !== null}{@const deleter = deleteCtx}<DeleteButton
							{ctx}
							label={t('person.delete_stint')}
							title={t('person.delete_stint_title')}
							body={endedIn(stint)?.ending?.kind === 'transfer'
								? t('person.delete_stint_undoes_transfer')
								: t('person.delete_stint_body')}
							act={() => {
								// the stint that ended in this one takes that back in the same write: a transfer is undone and the
								// stint open again, an exit no longer opens its loans here
								const prior = endedIn(stint);
								return deleter.transaction([
									deleter.delete.employment([
										{ target: { id: stint.id, revision: stint.revision } }
									]),
									...(prior?.ending == null
										? []
										: [
												deleter.update.employment([
													{
														target: { id: prior.id, revision: prior.revision },
														set:
															prior.ending.kind === 'transfer'
																? {
																		effective_range: { from: prior.effective_range.from, to: null },
																		ending: null
																	}
																: { ending: { ...prior.ending, loans_to: null } }
													}
												])
											])
								]);
							}}
						/>{/if}
				</Cluster>
			{/if}
		</Stack>
	{/if}
{/snippet}

<!-- under the last day: the day itself, where clearing it cancels the exit, and how the stint ended: an exit's answers, or that it was transferred -->
{#snippet left(stint: StintRow, _entry: DatedEntry, viewing: boolean)}
	{@const exit = exitOf(stint)}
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
		{#if exit !== null}
			<ExitAnswers
				{ctx}
				id="stint-{stint.id}"
				value={exit}
				on_change={(ending) =>
					(answers = { ...answers, [stint.id]: { ...answers[stint.id], ending } })}
				readonly={viewing}
			/>
		{:else if stint.ending?.kind === 'transfer'}
			<Column span="all">
				<p class="text-sm text-muted-foreground">{t('contract.transferred_help')}</p>
			</Column>
		{/if}
	</Grid>
{/snippet}

<Form
	{ctx}
	of="employee_profile"
	id={person}
	fields={[]}
	{writes}
	validate={problems}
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
{#if starting !== null && hireCtx !== null}
	<StintStart
		ctx={hireCtx}
		{person}
		{read}
		from={starting.from}
		onclose={() => (starting = null)}
	/>
{/if}
{#if ending !== null && moveCtx !== null}
	<StintEnd ctx={moveCtx} {read} stint={ending} onclose={() => (ending = null)} />
{/if}
{#if moved !== null}
	{@const { stint, firstDay } = moved}
	<Sheet
		open
		on_open_change={(next) => !next && !moving.pending && (moved = null)}
		title={t('person.move_first_day')}
	>
		<Stack gap="md">
			<p class="text-sm text-muted-foreground">{t('person.move_first_day_help')}</p>
			<FieldControl id="stint-first-day" label={t('person.first_day')}>
				<Editor
					{ctx}
					id="stint-first-day"
					name="first_day"
					kind={{ kind: 'date' }}
					value={firstDay}
					disabled={moving.pending}
					on_change={(next) =>
						(moved = { stint, firstDay: next == null ? null : PlainDate.unsafe(String(next)) })}
				/>
			</FieldControl>
			<Cluster gap="sm" justify="end">
				<Button variant="outline" disabled={moving.pending} onclick={() => (moved = null)}>
					{t('component.cancel')}
				</Button>
				<Button disabled={moving.pending || firstDay === null} onclick={move}>
					{t('person.save')}
				</Button>
			</Cluster>
		</Stack>
	</Sheet>
{/if}
