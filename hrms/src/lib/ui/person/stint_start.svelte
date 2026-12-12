<script lang="ts">
	/**
	 * A new stint with its first terms and statutory parameters, in one write: a hire or a rehire, or (given the stint
	 * the person leaves) a transfer, which ends that stint the day before and starts the next under the other company
	 * on the terms carried over. A transfer's loans move with the person under the same law, and are settled or opened
	 * again under another, in the same write. A write whose outcome is unknown goes again as it was, under its key.
	 */
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Combobox,
		confirm_action,
		Editor,
		FieldControl,
		is_json_schema,
		notify_outcome,
		Sheet,
		toast,
		type Value
	} from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
	import { Cluster, Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import { DateTime, Effect } from 'effect';
	import { inForce } from '../../dated.js';
	import {
		accountsOf,
		latestLeft
	} from '../../../data/model/employee_profile/employee_balance/service/core.js';
	import {
		parametersChange,
		termsChange
	} from '../../../data/model/employee_profile/service/person.js';
	import { jsonObject, type JsonObject } from '../../foundation.js';
	import { pageLaws } from '../law.svelte.js';
	import { paidPeriods } from '../payroll/paid_period.svelte.js';
	import { categoryValues } from './contract_categories.js';
	import ContractTermsEditor, { datedKind } from './contract_terms_editor.svelte';
	import type { PersonRead, StintRow } from './person_read.svelte.js';
	import { loansRead, outstandingOf, transferActs, type Writes } from './stint_loans.js';

	let {
		ctx,
		person,
		read,
		from = null,
		onclose
	}: {
		ctx: PageContext;
		person: Id<'employee_profile'>;
		read: PersonRead;
		/** The stint a transfer leaves. */
		from?: StintRow | null;
		onclose: () => void;
	} = $props();
	const t: PageContext['t'] = (key, vars) => ctx.t(key, vars);
	const today = ctx.clock('day').today;
	const paid = paidPeriods(ctx);
	const codeOf = (entity: unknown) => read.company(entity)?.settings_code;
	// the law of the company chosen, not every jurisdiction's
	const laws = pageLaws(ctx, () =>
		entity === null ? [] : [codeOf(entity)].flatMap((code) => code ?? [])
	);
	/** The months a transfer can start: this one, if no run has taken it, and the year ahead. */
	const months = Array.from({ length: 13 }, (_, index) => {
		const first = PlainDate.unsafe(
			DateTime.formatIsoDateUtc(
				DateTime.add(DateTime.startOf(DateTime.makeUnsafe(today), 'month'), { months: index })
			)
		);
		return { value: first, label: first.slice(0, 7) };
	});

	let entity = $state<Id<'entity'> | null>(null);
	// a hire starts on its own day; a transfer on the first of a month
	let firstDay = $state<PlainDate | null>(from === null ? today : (months[1]?.value ?? null));
	let serviceStart = $state<PlainDate | null>(null);
	let termsEdit = $state<Value | null>(null);
	let parametersEdit = $state<Value | null>(null);
	let settleLoans = $state(false);
	let note = $state('');
	type SentRequest = { readonly acts: Writes; readonly key: string };
	type WriteState =
		| { readonly _tag: 'idle' }
		| { readonly _tag: 'failed'; readonly message: string }
		| { readonly _tag: 'sending'; readonly request: SentRequest | null }
		| { readonly _tag: 'awaiting_retry'; readonly request: SentRequest };
	/** The write lifecycle: once sent with an unknown/running outcome, the form stays locked until settled or retried. */
	let writeState = $state<WriteState>({ _tag: 'idle' });
	const saving = $derived(writeState._tag === 'sending');
	const locked = $derived(writeState._tag === 'sending' || writeState._tag === 'awaiting_retry');

	const lastDay = $derived(
		from === null || firstDay === null
			? null
			: PlainDate.unsafe(
					DateTime.formatIsoDateUtc(DateTime.subtract(DateTime.makeUnsafe(firstDay), { days: 1 }))
				)
	);
	/** The new stint's law: its company's jurisdiction as it stands on the day it starts. */
	const law = $derived(
		entity === null || firstDay === null ? undefined : laws.on(codeOf(entity), firstDay)
	);
	const sameLaw = $derived(
		from !== null &&
			entity !== null &&
			codeOf(entity) !== undefined &&
			codeOf(entity) === codeOf(from.entity_id)
	);
	const held = $derived(
		from === null
			? null
			: ctx.query({
					employee_balance: {
						where: { employee_id: { eq: person } },
						fields: ['account'],
						limit: 1
					},
					loan_catalog_entry: {
						where: { employment_id: { eq: from.id } },
						fields: ['id', 'quantity'],
						limit: 10000
					},
					loan_catalog_entry_repayment: {
						where: { employment_id: { eq: from.id } },
						fields: ['loan_id', 'amount', 'payroll_run_id'],
						limit: 10000
					}
				})
	);
	const leaveDays = $derived(
		latestLeft(
			accountsOf(held?.current?.employee_balance.rows[0]?.account),
			'leave',
			'ANNUAL_LEAVE'
		)
	);
	const loanTotal = $derived(
		outstandingOf(
			held?.current?.loan_catalog_entry.rows ?? [],
			held?.current?.loan_catalog_entry_repayment.rows ?? []
		).reduce((sum, item) => sum + item.amount, 0)
	);
	/** What the person holds on the old stint's last day, less what the target cannot take. */
	const carried = (state: JsonObject): JsonObject => {
		const allowed = categoryValues(law);
		return Object.fromEntries(
			Object.entries(state).filter(([name, value]) => {
				// a pay group and a shift pattern are their company's
				if (name === 'pay_group_id' || name === 'shift_pattern_id')
					return entity === from?.entity_id;
				// a category the old jurisdiction used is dropped, never submitted
				const values = allowed[name];
				return (
					sameLaw || !(name in allowed) || values === undefined || values.includes(String(value))
				);
			})
		);
	};
	const baseTerms = $derived(
		from === null || lastDay === null
			? {}
			: carried(inForce(from.terms.map(jsonObject).map(termsChange), lastDay).state)
	);
	const baseParameters = $derived.by((): JsonObject => {
		if (from === null || lastDay === null) return {};
		const schema = law?.settings.employee_statutory_parameters;
		const on = (stint: StintRow) =>
			inForce(stint.parameters.map(jsonObject).map(parametersChange), lastDay).state;
		if (sameLaw || schema == null || !is_json_schema(schema)) return { parameters: on(from) };
		// the person's parameters from their latest stint under the target law; another jurisdiction's never carry over
		const prior = read.stints.find(
			(stint) => stint.id !== from.id && codeOf(stint.entity_id) === codeOf(entity)
		);
		return prior === undefined ? {} : { parameters: on(prior) };
	});
	const terms = $derived(termsEdit ?? baseTerms);
	const parameters = $derived(parametersEdit ?? baseParameters);
	const valid = $derived(
		entity !== null &&
			firstDay !== null &&
			law !== undefined &&
			(from === null || (lastDay !== null && lastDay >= from.effective_range.from))
	);
	const title = $derived(
		from !== null
			? t('contract.transfer')
			: read.stints.length > 0
				? t('person.rehire')
				: t('person.hire')
	);

	function chooseEntity(next: Id<'entity'> | null) {
		entity = next;
		termsEdit = null;
		parametersEdit = null;
	}
	/** The sheet as one act map under a fresh key, or none while it is incomplete or HR declines to amend a paid period. */
	const prepared = Effect.fnUntraced(function* () {
		const target = law;
		if (!valid || entity === null || firstDay === null || target === undefined) return null;
		// a stint that starts in a paid period amends it: HR is asked first, as on an entry
		const question = paid.question([{ day: firstDay, entity }]);
		if (question && !(yield* confirm_action(question))) return null;
		const told = jsonObject(parameters);
		const next = jsonObject({
			employee_id: person,
			entity_id: entity,
			effective_range: { from: firstDay, to: null },
			...(from === null
				? serviceStart === null
					? {}
					: { service_started_on: serviceStart }
				: {
						// credited service and the dated events move with the person inside one jurisdiction
						...(sameLaw && from.service_started_on != null
							? { service_started_on: from.service_started_on }
							: {}),
						...(sameLaw && from.events != null ? { events: from.events } : {})
					}),
			terms: [{ ...jsonObject(terms), effective_from: firstDay }],
			...(Object.keys(told).length === 0
				? {}
				: { parameters: [{ ...told, effective_from: firstDay }] })
		});
		const acts: Writes =
			from === null || lastDay === null
				? { 'employment.create': [next] }
				: transferActs(
						yield* ctx.query(loansRead(from.id)),
						from,
						{
							lastDay,
							reason: `${t('contract.transfer')}${note.trim() === '' ? '' : ` · ${note.trim()}`}`
						},
						next,
						{ entityId: entity, law: target, carry: sameLaw, settle: settleLoans }
					);
		return { acts, key: crypto.randomUUID() };
	});
	function commit() {
		if (writeState._tag === 'sending') return;
		const existing = writeState._tag === 'awaiting_retry' ? writeState.request : null;
		writeState = { _tag: 'sending', request: existing };
		fork(
			Effect.gen(function* () {
				const request = existing ?? (yield* prepared());
				if (request === null) {
					writeState = { _tag: 'idle' };
					return;
				}
				writeState = { _tag: 'sending', request };
				const outcome = yield* ctx.act(request.acts, { key: request.key }).pipe(
					Effect.catchTags({
						ActRefused: ({ message }) => Effect.succeed({ kind: 'refused' as const, message }),
						ActConflict: () => Effect.succeed({ kind: 'conflict' as const }),
						ActUnknown: () => Effect.succeed({ kind: 'unknown' as const })
					})
				);
				notify_outcome(ctx, outcome);
				// not known yet: the same write goes again under its key, and answers from its commit if it made one
				if (outcome.kind === 'unknown' || outcome.kind === 'running') {
					writeState = { _tag: 'awaiting_retry', request };
					return;
				}
				if (outcome.kind === 'refused') {
					writeState = { _tag: 'failed', message: outcome.message };
					return;
				}
				writeState = { _tag: 'idle' };
				if (outcome.kind !== 'conflict') onclose();
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						const message = error instanceof Error ? error.message : t('component.error');
						writeState = { _tag: 'failed', message };
						toast.error(message);
					})
				)
			)
		);
	}
</script>

<Sheet open on_open_change={(open) => !open && !locked && onclose()} {title}>
	<Stack gap="md">
		{#if writeState._tag === 'failed'}<p class="text-sm text-destructive">
				{writeState.message}
			</p>{/if}
		{#if from !== null}
			<p class="text-sm text-muted-foreground">{t('contract.change_help')}</p>
		{/if}
		<Grid minimum="compact">
			{#if from !== null}
				<FieldControl
					id="stint-month"
					label={t('contract.takes_effect')}
					{...!valid && lastDay !== null && lastDay < from.effective_range.from
						? { error: t('contract.last_day_invalid') }
						: {}}
				>
					<Combobox
						id="stint-month"
						options={months}
						value={firstDay}
						disabled={locked}
						on_change={(next) => (firstDay = next == null ? null : PlainDate.unsafe(next))}
					/>
				</FieldControl>
			{/if}
			<FieldControl
				id="stint-entity"
				label={from === null ? t('person.company') : t('contract.target_entity')}
			>
				<Combobox
					id="stint-entity"
					options={read.companies.map((row) => ({ value: row.id, label: row.name }))}
					value={entity}
					disabled={locked}
					on_change={chooseEntity}
				/>
			</FieldControl>
			{#if from === null}
				<FieldControl id="stint-first-day" label={t('person.first_day')}>
					<Editor
						{ctx}
						id="stint-first-day"
						name="first_day"
						kind={{ kind: 'date' }}
						value={firstDay}
						disabled={locked}
						on_change={(next) => (firstDay = next == null ? null : PlainDate.unsafe(String(next)))}
					/>
				</FieldControl>
				<FieldControl id="stint-service-start" label={t('person.service_started_on')}>
					<Editor
						{ctx}
						id="stint-service-start"
						name="service_started_on"
						kind={{ kind: 'date', optional: true }}
						value={serviceStart}
						disabled={locked}
						on_change={(next) =>
							(serviceStart = next == null ? null : PlainDate.unsafe(String(next)))}
					/>
				</FieldControl>
			{/if}
		</Grid>
		{#if entity !== null}
			{#if from === null}<p class="text-meta">{t('person.start_terms_hint')}</p>{/if}
			<FieldControl id="stint-terms" label={t('models.contract_terms.label')} wide>
				<ContractTermsEditor
					{ctx}
					{law}
					field={{
						id: 'stint-terms',
						name: 'terms',
						kind: datedKind(ctx, 'contract_terms'),
						value: terms,
						disabled: locked,
						on_change: (next) => (termsEdit = next)
					}}
				/>
			</FieldControl>
			<FieldControl id="stint-parameters" label={t('models.statutory_parameters.label')} wide>
				<ContractTermsEditor
					{ctx}
					{law}
					field={{
						id: 'stint-parameters',
						name: 'parameters',
						kind: datedKind(ctx, 'statutory_parameters'),
						value: parameters,
						disabled: locked,
						on_change: (next) => (parametersEdit = next)
					}}
				/>
			</FieldControl>
		{/if}
		{#if from !== null}
			<Grid minimum="compact">
				{#if loanTotal > 0 && !sameLaw}
					<FieldControl id="stint-settle-loans" label={t('contract.settle_loan')}>
						<Editor
							{ctx}
							id="stint-settle-loans"
							name="settle_loans"
							kind={{ kind: 'bool' }}
							value={settleLoans}
							disabled={locked}
							on_change={(next) => (settleLoans = next === true)}
						/>
					</FieldControl>
				{/if}
				<Column span="all">
					<FieldControl id="stint-note" label={t('contract.reason')} wide>
						<Editor
							{ctx}
							id="stint-note"
							name="reason"
							kind={{ kind: 'text' }}
							value={note}
							disabled={locked}
							on_change={(next) => (note = next == null ? '' : String(next))}
						/>
					</FieldControl>
				</Column>
			</Grid>
			{#if entity !== null}
				<p class="text-sm text-muted-foreground">
					{sameLaw
						? t('contract.leave_carry_preview', { days: leaveDays })
						: t('contract.leave_settle_preview', { days: leaveDays })}
				</p>
				{#if loanTotal > 0}
					<p class="text-sm text-muted-foreground">
						{sameLaw
							? t('contract.loan_carry_preview', { amount: loanTotal })
							: t('contract.loan_preview', { amount: loanTotal })}
					</p>
				{/if}
			{/if}
		{/if}
		<Cluster gap="sm" justify="end">
			<Button variant="outline" disabled={locked} onclick={onclose}>{t('component.cancel')}</Button>
			<Button
				disabled={saving || (writeState._tag !== 'awaiting_retry' && !valid)}
				onclick={commit}
			>
				{title}
			</Button>
		</Cluster>
	</Stack>
</Sheet>
