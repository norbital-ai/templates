import {
	automation,
	Instant,
	type AutomationCtx,
	type Id,
	type Page,
	type Row,
	type WriteTrigger,
	type Written
} from '@norbital-ai/fuselage';
import type { ReadFailed } from '@norbital-ai/fuselage/errors';
import { Cause, Effect, Record as Records } from 'effect';
import { dayIn } from '../service/dated/io.js';
import {
	isJsonObject,
	jsonObject,
	stableJson,
	type JsonObject
} from '../service/foundation/+service.js';
import { idOf, idsOf, queryRows, type Reader } from '../service/reads/io.js';
import { objectValue, refId } from '../service/foundation/+service.js';
import {
	INPUTS,
	PAY_WRITES,
	REFERS,
	type InputModel
} from '../data/model/payroll_run/service/inputs.js';
import { carrierOf, monthsOf, workOut } from '../data/model/payroll_run/service/months.js';
import { PAYROLL_FAILURES } from '../data/model/payroll_run/service/refusals.js';
import {
	loadCompanies,
	loadPeople,
	runOf,
	type CalculatedPayslip
} from '../data/model/payroll_run/service/run_loader.js';

/** Person-months one step works out: a page of people is as many as fit, one person's months always together. */
const MONTHS_A_STEP = 240;
/** The pause before the next step: steps that start one another at once stop after eight, and after thirty a minute. */
const PAUSE_MS = 3_000;
const ATTEMPTS = 3;
/** The most people a pass names: more are everyone. */
const NAMED = 1_000;

type Ctx = Pick<AutomationCtx, 'query' | 'update' | 'schedule' | 'now' | 'attempt'> & {
	readonly trigger: { readonly id: string };
};
/** Whom a pass goes through: these people, or everyone the run pays. */
type People = readonly string[] | undefined;
type Calculation = Row<'payroll_run'>['calculation'];
type Working = Extract<Calculation, { kind: 'working' }>;

/**
 * Works out what an open run pays, and keeps it right until it is closed. Whatever pay is worked out from changes, each
 * open run the change reaches says on itself whom it has to go through again (`payroll_run.calculation`), and its pass
 * goes through them a page a step: every closed month as the records now stand, and the run's own. Only what comes out
 * differently is written, so going through it again is always safe. Where a pass stands is on the run and nowhere else:
 * a step that dies is started again from there, and a run that cannot be worked out says why.
 */
export default automation({
	description: 'automations.payroll_calculation.description',
	input: {
		/** The run whose pass this step goes on with, from where the run says it stands. */
		run: { kind: 'ref', to: 'payroll_run', optional: true },
		/**
		 * A run to go through again, everyone it pays: asked for as its day turns, and by hand. With neither, every open
		 * run the change that started this reaches.
		 */
		again: { kind: 'ref', to: 'payroll_run', optional: true }
	},
	on: [
		// a run nothing has written for a quarter of an hour while its pass goes through it: the pass died where it could
		// not say so, and goes on from where the run stands. Half an hour: the run says it failed. The clock alone tells
		// both, and at once where no step ran meanwhile: a step that still has its turn works the run out all the same
		{
			model: 'payroll_run',
			at: 'updated_at',
			offset: ['15min', '30min'],
			where: { state: { eq: 'PREPARING' }, calculation: { contains: { kind: 'working' } } }
		},
		// everything pay is worked out from
		...PAY_WRITES,
		// a run nobody agreed to close, or to reopen, stands as it did, and no write to it says so
		{
			model: 'approval_request',
			verbs: ['update'],
			changed: ['status'],
			where: { model: { eq: 'payroll_run' }, status: { in: ['Rejected', 'Withdrawn'] } }
		}
	],
	batch: '10s',
	concurrency: { max: 1 },
	policies: ['payroll_execution'],
	retry: { attempts: ATTEMPTS, backoff: '10s' },
	run: function* ({ run, again }, ctx) {
		const { trigger } = ctx;
		if (run != null) {
			yield* step(ctx, run).pipe(
				// closed or deleted meanwhile, or a record moved under it: the same step again
				Effect.catchTag('ActConflict', () => go(ctx, run)),
				// a formula the law cannot work out, a law or a record that cannot be read: the run waits for HR, and says so
				Effect.catchTag(PAYROLL_FAILURES, ({ message }) => stuck(ctx, [run], message)),
				// whatever else ends it: the run says it failed, and the failed step holds the error
				Effect.tapCause((cause) =>
					Cause.hasInterruptsOnly(cause) ? Effect.void : stuck(ctx, [run])
				)
			);
			return;
		}
		if (trigger.kind === 'system' && trigger.cause === 'time') {
			if (trigger.offset === '15min')
				yield* Effect.forEach(trigger.records, (silent) => go(ctx, silent), {
					concurrency: 'unbounded',
					discard: true
				});
			else yield* stuck(ctx, trigger.records);
			return;
		}
		const write = trigger.kind === 'system' && trigger.cause === 'write' ? trigger : undefined;
		const inputs = (write?.changes ?? []).flatMap((change) =>
			change.model === 'approval_request' ? [] : [change]
		);
		// asked for by hand, a request turned down, or more than a window lists: everyone
		const reach =
			write === undefined || write.overflow || inputs.length < write.changes.length
				? undefined
				: yield* reachedBy(ctx, inputs);
		// a run just made is gone through whole already. Made beside another, it has that one's months to count
		const [first, ...rest] = write?.changes ?? [];
		const made =
			first?.model === 'payroll_run' && first.verb === 'create' && rest.length === 0
				? [first.id]
				: [];
		yield* reworked(ctx, reach, again ?? undefined, made);
	}
});

/** A run's pass goes on, a step at a time under the run's own key: however many ask for its next step, one waits. */
const go = (ctx: Ctx, run: Id<'payroll_run'>) =>
	ctx.schedule(
		'payroll_calculation',
		{ run },
		{
			key: `payroll_run:${run}`,
			conflict: 'earliest',
			at: Instant.fromEpochMillis(Date.parse(ctx.now) + PAUSE_MS)
		}
	);

/** Whom writes reach: these people and everyone under these laws, or `undefined` for anyone. */
type Reach =
	{ readonly people: ReadonlySet<string>; readonly laws: ReadonlySet<string> } | undefined;
/** The rows a window of writes names, by input, each with the references that lead to whom it reaches. */
const namedRows = (
	read: Reader,
	ids: ReadonlyMap<string, { readonly ids: ReadonlySet<string> }>
) => {
	const of = <M extends InputModel>(model: M) =>
		({ where: { id: { in: idsOf(model, ids.get(model)?.ids ?? []) } }, limit: 10_000 }) as const;
	const input = <M extends InputModel>(model: M) => ({ name: 'payroll', ...of(model) }) as const;
	const reads = {
		employee_profile: () =>
			read.employee_profile({ ...input('employee_profile'), omit: ['employment'] }),
		dependant: () => read.dependant({ ...input('dependant') }),
		employment: () => read.employment({ ...input('employment') }),
		contract_terms: () => read.contract_terms({ ...input('contract_terms') }),
		statutory_parameters: () => read.statutory_parameters({ ...input('statutory_parameters') }),
		roster_entry: () => read.roster_entry({ ...input('roster_entry') }),
		leave_catalog_entry: () =>
			read.leave_catalog_entry({
				...input('leave_catalog_entry'),
				omit: ['leave_catalog_entry_day']
			}),
		leave_catalog_entry_day: () =>
			read.leave_catalog_entry_day({
				name: 'default',
				...of('leave_catalog_entry_day')
			}),
		claim_catalog_entry: () => read.claim_catalog_entry({ ...input('claim_catalog_entry') }),
		adhoc_catalog_entry: () => read.adhoc_catalog_entry({ ...input('adhoc_catalog_entry') }),
		loan_catalog_entry: () => read.loan_catalog_entry({ ...input('loan_catalog_entry') }),
		loan_catalog_entry_repayment: () =>
			read.loan_catalog_entry_repayment({ ...input('loan_catalog_entry_repayment') }),
		employee_balance: () => read.employee_balance({ ...input('employee_balance') }),
		ledger_entry: () => read.ledger_entry({ ...input('ledger_entry') }),
		entity: () => read.entity({ ...input('entity') }),
		entity_change: () => read.entity_change({ ...input('entity_change') }),
		pay_group: () => read.pay_group({ ...input('pay_group') }),
		shift_definition: () => read.shift_definition({ ...input('shift_definition') }),
		shift_pattern: () => read.shift_pattern({ ...input('shift_pattern') }),
		holiday: () => read.holiday({ ...input('holiday') }),
		work_event: () => read.work_event({ ...input('work_event') }),
		jurisdiction: () => read.jurisdiction({ name: 'default', ...of('jurisdiction') }),
		jurisdiction_change: () =>
			read.jurisdiction_change({ name: 'row', ...of('jurisdiction_change'), omit: ['law'] }),
		statutory_finding: () =>
			read.statutory_finding({ name: 'standing', ...of('statutory_finding') }),
		payroll_run: () => read.payroll_run({ ...input('payroll_run') }),
		obligation: () => read.obligation({ ...input('obligation') })
	} satisfies {
		readonly [M in InputModel]: () => Effect.Effect<Page<unknown>, ReadFailed>;
	};
	return queryRows(
		Records.map(
			Records.filter<string, () => Effect.Effect<Page<unknown>, ReadFailed>>(reads, (_, model) =>
				ids.has(model)
			),
			(read) => read()
		)
	);
};
/** Whom a window of writes to the inputs reaches, as the list says (`INPUTS`). */
const reachedBy = Effect.fnUntraced(function* (
	{ query }: Ctx,
	changes: WriteTrigger<Written<InputModel>>['changes']
) {
	const gone = new Map(
		changes.flatMap(({ id, refs }) => (refs === undefined ? [] : [[String(id), refs] as const]))
	);
	const reach = { person: new Set<string>(), law: new Set<string>() };
	const reads = new Map<
		string,
		{ readonly to: Set<string>; readonly path: readonly string[]; readonly ids: Set<string> }
	>();
	/** Follows a row to whom it reaches: past every row deleted with it by the references that held, the rest by a read. */
	const follow = (to: Set<string>, model: string, id: string, path: readonly string[]): boolean => {
		const refs = gone.get(id);
		if (refs === undefined) {
			const read = reads.get(model) ?? { to, path, ids: new Set<string>() };
			reads.set(model, read);
			read.ids.add(id);
			return true;
		}
		const [ref = '', ...rest] = path;
		const next = refs[ref];
		if (next === undefined) return false;
		if (rest.length > 0) return follow(to, REFERS[ref] ?? '', next, rest);
		to.add(next);
		return true;
	};
	const paid: string[] = [];
	for (const { model, verb, id } of changes) {
		const { reaches } = INPUTS[model];
		if (verb === 'update' && 'moves' in INPUTS[model]) return undefined;
		// a run closed has paid the people in it, and one reopened no longer has
		if (model === 'payroll_run' && verb === 'update') paid.push(id);
		// a deleted row that held no reference may have been anyone's
		else if (
			!('person' in reaches
				? follow(reach.person, model, id, reaches.person)
				: follow(reach.law, model, id, reaches.law))
		)
			return undefined;
	}
	const [found, payslip] = yield* Effect.all(
		[
			// a read names at least one model: a window of runs closed or reopened names none
			reads.size === 0
				? Effect.succeed<Readonly<Record<string, readonly JsonObject[]>>>({})
				: namedRows(query, reads),
			query.payslip({
				name: 'payroll',
				where: { payroll_run_id: { in: idsOf('payroll_run', paid) } },
				omit: ['payroll_run_id', 'employment_id', 'breakdown'],
				limit: 10_000
			})
		],
		{ concurrency: 'unbounded' }
	);
	if (payslip.next != null) return undefined;
	for (const slip of payslip.rows) reach.person.add(slip.employee_id);
	for (const [model, { to, path, ids }] of reads) {
		const rows = (found[model] ?? []).filter(isJsonObject);
		// a row deleted since may have been anyone's
		if (rows.length < ids.size) return undefined;
		for (const row of rows) {
			const end = path
				.slice(0, -1)
				.reduce<JsonObject>((at, ref) => objectValue(at[ref] ?? {}), row);
			const held = refId(end[path.at(-1) ?? 'id']);
			if (held === undefined) return undefined;
			to.add(held);
		}
	}
	return { people: reach.person, laws: reach.law };
});

/** The people two passes go through between them. */
const both = (one: People, other: People): People =>
	one === undefined || other === undefined ? undefined : [...new Set([...one, ...other])];
/** A pass's people as the run holds them: everyone is left unnamed. */
const named = (people: People) => (people === undefined || people.length > NAMED ? {} : { people });
/**
 * A run's calculation once a change reaches these people. A draft is gone through for them, its other payslips standing
 * as they did `since` it became one. A pass that has not begun takes them in. One that has leaves them to the pass that
 * waits for it, so every pass ends and at most one waits. A run that could not be worked out is gone through whole: whom
 * its pass had left is not known.
 */
const reached = (held: Calculation, people: People, since: Instant): Working => {
	if (held.kind === 'current') return { kind: 'working', ...named(people), since };
	if (held.kind === 'stuck') return { kind: 'working' };
	const { people: own, after, next, ...pass } = held;
	if (after == null) return { ...pass, ...named(both(own ?? undefined, people)) };
	return {
		...pass,
		...named(own ?? undefined),
		after,
		next: named(next == null ? people : both(next.people ?? undefined, people))
	};
};

/**
 * Takes a change into the open runs it reaches: each says whom it has to go through again, and its pass goes on. A run
 * whose closing waits for approval stands still until that is decided.
 */
const reworked = Effect.fnUntraced(function* (
	ctx: Ctx,
	reach: Reach,
	only: Id<'payroll_run'> | undefined,
	made: readonly string[]
) {
	const people = reach === undefined ? undefined : [...reach.people];
	const { payroll_run, employment } = yield* Effect.all(
		{
			payroll_run: ctx.query.payroll_run({
				name: 'default',
				where:
					only === undefined
						? { state: { ne: 'CLOSED' } }
						: { id: { eq: only }, state: { ne: 'CLOSED' } },
				limit: 10_000,
				// a run whose closing waits for approval is closed as it was asked for: agreed to, the next run pays what
				// changed meanwhile; sent back, it catches up
				as_of: 'approved',
				omit: ['payslips', 'pay_group_id']
			}),
			// where the people reached work or worked: a change is taken into those companies' runs
			employment: ctx.query.employment({
				name: 'kiosk',
				where: { employee_id: { in: idsOf('employee_profile', people ?? []) } },
				limit: 10_000
			})
		},
		{ concurrency: 'unbounded' }
	);
	const companies = new Set(employment.rows.map((stint) => stint.entity_id));
	/** Everyone a run pays is reached: by its law, or by a change that can be anyone's. */
	const whole = (law: string | undefined) => reach === undefined || reach.laws.has(law ?? '');
	const runs = payroll_run.rows.filter(
		({ entity_id: company }) =>
			company != null &&
			(whole(company.settings_code) || employment.next != null || companies.has(company.id))
	);
	const marks = runs.flatMap((run) => {
		if (run.$approval != null || made.includes(run.id)) return [];
		const calculation = reached(
			run.calculation,
			whole(run.entity_id?.settings_code) ? undefined : people,
			run.updated_at
		);
		return stableJson(calculation) === stableJson(run.calculation)
			? []
			: [
					{
						target: { id: run.id, revision: run.revision },
						// nobody closes it on figures a change has reached
						set: { state: 'PREPARING' as const, calculation }
					}
				];
	});
	if (marks.length > 0)
		yield* ctx.update.payroll_run(marks, { key: `${ctx.trigger.id}:${ctx.attempt}:reached` });
	yield* Effect.forEach(
		runs.filter((run) => run.$approval == null),
		(run) => go(ctx, run.id),
		{ concurrency: 'unbounded', discard: true }
	);
});

/** Works a run out for the next page of the people its pass has left, and writes what comes out differently. */
const step = Effect.fnUntraced(function* (ctx: Ctx, id: Id<'payroll_run'>) {
	const { payroll_run, adhoc_catalog_entry } = yield* Effect.all(
		{
			payroll_run: ctx.query.payroll_run({
				name: 'default',
				where: { id: { eq: id } },
				limit: 1,
				// a run whose closing waits for approval is a draft here: it stands still
				as_of: 'approved',
				omit: ['payslips']
			}),
			// what HR named for an off-cycle run, beside the people the run names itself
			adhoc_catalog_entry: ctx.query.adhoc_catalog_entry({
				name: 'payroll',
				where: { payroll_run_id: { eq: id } },
				limit: 10_000
			})
		},
		{ concurrency: 'unbounded' }
	);
	const run = payroll_run.rows[0];
	if (run?.entity_id == null || run.pay_group_id == null || run.state === 'CLOSED') return;
	const group = run.pay_group_id.id;
	// a step that has its turn is the run's next pass. A run that says it failed, with no reason of the law's, says so
	// of the pass before, or of half an hour without one: this one goes through everyone again
	const held: Calculation =
		run.calculation.kind === 'stuck' && run.calculation.reason == null
			? { kind: 'working' }
			: run.calculation;
	// a draft is worked out, and a run the law cannot work out waits for a change: neither has a pass
	if (held.kind !== 'working') return;
	const offCycle = run.kind === 'OFF_CYCLE';
	const law = run.entity_id.settings_code;
	const today = dayIn(Date.parse(ctx.now), run.entity_id.time_zone);
	// an off-cycle run pays on the day it is closed: until then, today
	const pay_date = offCycle ? today : run.pay_date;
	const companies = yield* loadCompanies(ctx.query, law);
	const row = yield* Effect.fromResult(
		runOf(jsonObject({ ...run, entity_id: run.entity_id.id, pay_group_id: group, pay_date }))
	);
	const ran = companies.data.payroll_run.filter((other) => other.entity_id === row.entity_id);
	const carrier = carrierOf(ran.filter((other) => other.state !== 'CLOSED'));
	const { found, paid } = yield* Effect.all(
		{
			// whom the run pays: everyone its pay group's terms name, or a run of it paid, or of a group whose people it
			// puts right; off cycle, whom HR named, and whom its payslips still hold
			found: Effect.all(
				{
					employment: ctx.query.employment({
						name: 'groups',
						where: offCycle
							? { id: { in: [] } }
							: { terms: { some: { pay_group_id: { eq: group } } } },
						omit: ['terms'],
						limit: 10_000
					}),
					payslip: ctx.query.payslip({
						name: 'default',
						where: {
							payroll_run_id: {
								is: offCycle
									? { id: { eq: id } }
									: {
											pay_group_id: {
												in: idsOf('pay_group', [
													group,
													...ran.flatMap(({ pay_group_id: other }) =>
														carrier(other) === id ? [other] : []
													)
												])
											}
										}
							}
						},
						aggregate: { by: ['employee_id'], count: true },
						limit: 10_000
					})
				},
				{ concurrency: 'unbounded' }
			),
			// the months each person was paid for under this law, whichever pay group or company paid them: a step works
			// every one of them out again
			paid: ctx.query.payslip({
				name: 'default',
				where: {
					payroll_run_id: {
						is: { entity_id: { is: { settings_code: { eq: law } } }, state: { eq: 'CLOSED' } }
					}
				},
				aggregate: { by: ['employee_id'], count: true },
				limit: 10_000
			})
		},
		{ concurrency: 'unbounded' }
	);
	const chosen = new Set<string>([
		...(run.people ?? []),
		...adhoc_catalog_entry.rows.flatMap((entry) => entry.employment_id?.employee_id ?? [])
	]);
	const everyone = new Set([
		...found.employment.rows.map((stint) => stint.employee_id),
		...found.payslip.rows.map(({ key }) => key.employee_id),
		...(offCycle ? idsOf('employee_profile', chosen) : [])
	]);
	// what was closed since its payslips last stood can have paid anyone in it: everyone, from the first
	const stood = held.since;
	const behind =
		stood != null &&
		ran.some((other) => other.state === 'CLOSED' && String(other.updated_at) > String(stood));
	const pass: Working = behind ? { kind: 'working' } : held;
	const since = pass.since ?? ctx.now;
	const { months } = yield* Effect.fromResult(monthsOf(companies, row));
	const span = [...months.map(({ attendance }) => attendance.from), run.salary_coverage.from];
	const ends = [...months.map(({ closes }) => closes), String(run.salary_coverage.to)];
	const wanted = pass.people == null ? undefined : new Set<string>(pass.people);
	const { after } = pass;
	const left = [...everyone]
		.filter((person) => (wanted?.has(person) ?? true) && (after == null || person > after))
		.toSorted();
	// a page is the people whose months fit a step: those each was paid for, and those still open, the run's own among them
	const open = months.filter(({ stage }) => stage !== 'CLOSED').length;
	const closed = new Map(paid.rows.map(({ key, count }) => [key.employee_id, count]));
	let room = MONTHS_A_STEP;
	const page = left.filter((person, at) => {
		room -= open + (closed.get(person) ?? 0);
		return at === 0 || room >= 0;
	});
	const { data, stored } = yield* Effect.all(
		{
			data: loadPeople(ctx.query, page, {
				from: span.toSorted()[0] ?? '',
				to: ends.toSorted().at(-1) ?? ''
			}),
			stored: ctx.query.payslip({
				name: 'row',
				where: { payroll_run_id: { eq: id }, employee_id: { in: page } },
				limit: 10_000
			})
		},
		{ concurrency: 'unbounded' }
	);
	const slips = yield* Effect.suspend(() =>
		Effect.fromResult(workOut(companies, data, row, today))
	).pipe(Effect.withSpan('payroll.workOut'));
	const before = new Map(stored.rows.map((slip) => [String(slip.employee_id), slip]));
	const create = [];
	const update = [];
	for (const slip of slips) {
		// off cycle, someone HR took off the run has no payslip in it
		if (offCycle && !chosen.has(slip.employee_id)) continue;
		const kept = before.get(slip.employee_id);
		before.delete(slip.employee_id);
		if (kept === undefined) create.push(written(slip));
		else if (!sameSlip(kept, slip)) update.push({ target: kept, set: written(slip) });
	}
	const gone = [...before.values()];
	// where the run stands after this page: on with the same pass, then the pass that waited for it, then a draft
	const last = page.at(-1);
	const calculation: Calculation =
		last !== undefined && page.length < left.length
			? {
					kind: 'working',
					...named(pass.people ?? undefined),
					after: last,
					since,
					...(pass.next == null ? {} : { next: pass.next })
				}
			: pass.next != null
				? { kind: 'working', ...named(pass.next.people ?? undefined), since }
				: { kind: 'current' };
	yield* ctx.update.payroll_run(
		[
			{
				target: { id, revision: run.revision },
				// a page's payslips and where the run then stands are one write: no run closes between its last page and
				// its being a draft again
				set: {
					state: calculation.kind === 'current' ? 'DRAFT' : 'PREPARING',
					calculation,
					pay_date,
					...(create.length + update.length + gone.length === 0
						? {}
						: { payslips: { create, update, delete: gone } })
				}
			}
		],
		{ key: `${ctx.trigger.id}:${ctx.attempt}:page` }
	);
	if (calculation.kind === 'working') yield* go(ctx, id);
});

const AMOUNT = new Intl.NumberFormat('en', { useGrouping: false, maximumFractionDigits: 12 });
const AMOUNTS = [
	'basic_earnings',
	'gross_earnings',
	'net_pay',
	'total_deductions',
	'employer_cost',
	'employee_statutory',
	'tax_withheld'
] as const;
const written = (slip: CalculatedPayslip) => ({
	employee_id: idOf('employee_profile', slip.employee_id),
	employment_id: idOf('employment', slip.employment_id),
	basic_earnings: AMOUNT.format(slip.basic_earnings),
	gross_earnings: AMOUNT.format(slip.gross_earnings),
	net_pay: AMOUNT.format(slip.net_pay),
	total_deductions: AMOUNT.format(slip.total_deductions),
	employer_cost: AMOUNT.format(slip.employer_cost),
	employee_statutory: AMOUNT.format(slip.employee_statutory),
	tax_withheld: AMOUNT.format(slip.tax_withheld),
	breakdown: jsonObject(slip.breakdown)
});
const sameSlip = (stored: Row<'payslip'>, slip: CalculatedPayslip) =>
	stored.employment_id === slip.employment_id &&
	AMOUNTS.every((name) => Number(stored[name] ?? 0) === Number(AMOUNT.format(slip[name]))) &&
	stableJson(stored.breakdown) === stableJson(jsonObject(slip.breakdown));

/**
 * A run that cannot be worked out is no draft: it waits for a change, and says why on itself. `reason` is the law's own,
 * where a formula has no answer. With none, its pass failed and the failed step holds the error, or nothing was heard of
 * it for half an hour: a step that still has its turn works it out. Runs the clock names together say so in one write:
 * once the step it started for them has written one, the others are refused it.
 */
const stuck = Effect.fnUntraced(function* (
	ctx: Ctx,
	ids: readonly Id<'payroll_run'>[],
	reason?: string
) {
	const payroll_run = yield* ctx.query.payroll_run({
		name: 'row',
		where: { id: { in: ids }, state: { eq: 'PREPARING' } },
		limit: 10_000,
		// one whose reopening waits for approval is still closed
		as_of: 'approved'
	});
	// a draft is as it should be, and a run that has said why keeps its word unless the law now says another
	const marks = payroll_run.rows.flatMap(({ id, revision, calculation: held }) =>
		held.kind === 'current' ||
		(held.kind === 'stuck' && (reason === undefined || held.reason === reason))
			? []
			: [
					{
						target: { id, revision },
						set: {
							calculation: { kind: 'stuck' as const, ...(reason === undefined ? {} : { reason }) }
						}
					}
				]
	);
	if (marks.length > 0)
		yield* ctx.update.payroll_run(marks, { key: `${ctx.trigger.id}:${ctx.attempt}:stuck` });
});
