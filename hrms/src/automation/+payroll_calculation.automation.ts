import {
	automation,
	Instant,
	type AutomationCtx,
	type Id,
	type ReadRequestBase,
	type Row
} from '@norbital-ai/fuselage';
import { Cause, Effect } from 'effect';
import { jsonObject, stableJson, type JsonObject } from '../lib/foundation.js';
import { idOf, idsOf, objectValue, queryRows, refId } from '../lib/reads.js';
import { monthsOf, workOut } from '../data/model/payroll_run/service/months.js';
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
/** How soon a run whose closing waits for approval is looked at again. */
const CATCH_UP_MS = 5 * 60_000;
const ATTEMPTS = 3;
/** The most people a pass names: more are everyone. */
const NAMED = 1_000;

/** The records between a row a run reads and its person. A change to any other row it reads can reach anyone. */
const PERSON_ON: Readonly<Record<string, readonly string[]>> = {
	employment: [],
	dependant: [],
	roster_entry: ['employment_id'],
	leave_catalog_entry: ['employment_id'],
	leave_catalog_entry_day: ['leave_entry_id', 'employment_id'],
	claim_catalog_entry: ['employment_id'],
	adhoc_catalog_entry: ['employment_id'],
	loan_catalog_entry: ['employment_id'],
	loan_catalog_entry_repayment: ['employment_id'],
	contract_terms: ['employment_id'],
	statutory_parameters: ['employment_id'],
	ledger_entry: ['balance_id']
};

type Ctx = Pick<AutomationCtx, 'query' | 'act' | 'schedule' | 'now' | 'attempt'> & {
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
		 * A run to go through again, everyone it pays: asked for while its closing waits for approval, which no write
		 * tells of, and by hand. With neither, every open run the change that started this reaches.
		 */
		again: { kind: 'ref', to: 'payroll_run', optional: true }
	},
	// everything pay is worked out from
	on: [
		{ model: 'roster_entry' },
		{ model: 'leave_catalog_entry' },
		{ model: 'leave_catalog_entry_day' },
		{ model: 'claim_catalog_entry' },
		{ model: 'adhoc_catalog_entry' },
		{ model: 'loan_catalog_entry' },
		{ model: 'loan_catalog_entry_repayment' },
		{ model: 'ledger_entry' },
		// the person in a company: the stint, what was agreed and what the law is told by date, and their family
		{ model: 'employment' },
		{ model: 'contract_terms' },
		{ model: 'statutory_parameters' },
		{ model: 'dependant' },
		{ model: 'employee_profile', verbs: ['update'] },
		// the company, its calendar and how its days are worked
		{ model: 'entity', verbs: ['update'] },
		{ model: 'entity_change' },
		{ model: 'pay_group', verbs: ['update'] },
		{ model: 'holiday' },
		{ model: 'work_event' },
		{ model: 'shift_definition', verbs: ['update'] },
		{ model: 'shift_pattern' },
		// the law, put in and out of force by its finding, and a leaver's recovery once HR has it
		{ model: 'jurisdiction', verbs: ['update'] },
		{ model: 'jurisdiction_change' },
		{ model: 'statutory_finding', verbs: ['update'], changed: ['status'] },
		{
			model: 'obligation',
			verbs: ['update'],
			changed: ['state'],
			where: { occurrence_key: { like: 'recovery:%' } }
		},
		// the other runs: one made or deleted moves the months every draft counts, and one closed is paid from then on
		{ model: 'payroll_run', verbs: ['create', 'delete'] },
		{
			model: 'payroll_run',
			verbs: ['update'],
			changed: ['state'],
			where: { state: { eq: 'CLOSED' } }
		},
		// a run nothing has written for a quarter of an hour while its pass goes through it: the pass died where it could
		// not say so, and goes on from where the run stands. Half an hour: the run says it failed. The clock alone tells
		// both, and at once where no step ran meanwhile: a step that still has its turn works the run out all the same
		{
			model: 'payroll_run',
			at: 'updated_at',
			offset: ['15min', '30min'],
			where: { state: { eq: 'PREPARING' }, calculation: { contains: { kind: 'working' } } }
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
		// asked for by hand, or once an approval is decided: everyone
		const people = write === undefined ? undefined : yield* reachedBy(ctx, write);
		// a run just made is gone through whole already. Made beside another, it has that one's months to count
		const made =
			write?.model === 'payroll_run' && write.verb === 'create' && write.records.length === 1
				? write.records
				: [];
		yield* reworked(ctx, people, again ?? undefined, made);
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
/** Everyone again, once its closing is decided: one look in a while is enough, whatever asked for it. */
const later = (ctx: Ctx, run: Id<'payroll_run'>) =>
	ctx.schedule(
		'payroll_calculation',
		{ again: run },
		{
			key: `payroll_run:${run}:later`,
			conflict: 'keep',
			at: Instant.fromEpochMillis(Date.parse(ctx.now) + CATCH_UP_MS)
		}
	);

/** The people a change can reach, or `undefined` for anyone. */
const reachedBy = Effect.fnUntraced(function* (
	{ query }: Ctx,
	{
		model,
		records,
		verb,
		overflow
	}: {
		readonly model: string;
		readonly records: readonly string[];
		readonly verb: string;
		readonly overflow?: boolean;
	}
) {
	// what the platform does not tell yet: a window of several models or verbs names no record, a deleted row says
	// nothing of whose it was, and a list names at most a thousand
	if (overflow || verb === 'delete' || records.length > 1_000) return undefined;
	if (model === 'employee_profile') return idsOf('employee_profile', records);
	if (model === 'payroll_run') {
		// a draft made moves the months every other draft counts; a run closed has paid the people in it
		if (verb === 'create') return undefined;
		const { payslip } = yield* query({
			payslip: {
				where: { payroll_run_id: { in: idsOf('payroll_run', records) } },
				fields: ['employee_id'],
				limit: 10_000
			}
		});
		return payslip.next == null
			? idsOf(
					'employee_profile',
					payslip.rows.map((slip) => slip.employee_id)
				)
			: undefined;
	}
	const path = PERSON_ON[model];
	if (path === undefined) return undefined;
	const request: ReadRequestBase = {
		[model]: {
			where: { id: { in: records } },
			limit: 1_000,
			...path.reduceRight<JsonObject>((inner, ref) => ({ fields: [ref], [ref]: inner }), {
				fields: ['employee_id']
			})
		}
	};
	const rows = (yield* queryRows(query, request))[model] ?? [];
	if (rows.length < records.length) return undefined;
	return idsOf(
		'employee_profile',
		rows.map((row) => refId(path.reduce((held, ref) => objectValue(held[ref]), row).employee_id))
	);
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
 * whose closing waits for approval stands still, and is looked at again until that is decided.
 */
const reworked = Effect.fnUntraced(function* (
	ctx: Ctx,
	people: People,
	only: Id<'payroll_run'> | undefined,
	made: readonly string[]
) {
	const { payroll_run, employment } = yield* ctx.query({
		payroll_run: {
			where:
				only === undefined
					? { state: { ne: 'CLOSED' } }
					: { id: { eq: only }, state: { ne: 'CLOSED' } },
			fields: ['entity_id', 'state', 'calculation', 'revision', 'updated_at'],
			limit: 10_000,
			// a run whose closing waits for approval is closed as it was asked for: agreed to, the next run pays what
			// changed meanwhile; sent back, it catches up
			as_of: 'approved'
		},
		// where the people reached work: a change is taken into the runs of their companies
		employment: {
			where: { employee_id: { in: idsOf('employee_profile', people ?? []) } },
			fields: ['entity_id'],
			limit: 10_000
		}
	});
	const companies =
		people === undefined || employment.next != null
			? undefined
			: new Set(employment.rows.map((stint) => stint.entity_id));
	const runs = payroll_run.rows.filter((run) => companies?.has(run.entity_id) ?? true);
	const marks = runs.flatMap((run) => {
		if (run.$approval != null || made.includes(run.id)) return [];
		const calculation = reached(run.calculation, people, run.updated_at);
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
		yield* ctx.act(
			{ 'payroll_run.update': marks },
			{ key: `${ctx.trigger.id}:${ctx.attempt}:reached` }
		);
	yield* Effect.forEach(
		runs,
		(run) => (run.$approval == null ? go(ctx, run.id) : later(ctx, run.id)),
		{ concurrency: 'unbounded', discard: true }
	);
});

/** Works a run out for the next page of the people its pass has left, and writes what comes out differently. */
const step = Effect.fnUntraced(function* (ctx: Ctx, id: Id<'payroll_run'>) {
	const { payroll_run, adhoc_catalog_entry } = yield* ctx.query({
		payroll_run: {
			where: { id: { eq: id } },
			limit: 1,
			// a run whose closing waits for approval is a draft here: it stands still
			as_of: 'approved',
			entity_id: { fields: ['settings_code'] }
		},
		// what HR named for an off-cycle run
		adhoc_catalog_entry: {
			where: { payroll_run_id: { eq: id } },
			fields: ['employment_id'],
			limit: 10_000,
			employment_id: { fields: ['employee_id'] }
		}
	});
	const run = payroll_run.rows[0];
	if (run?.entity_id == null || run.state === 'CLOSED') return;
	// a step that has its turn is the run's next pass. A run that says it failed, with no reason of the law's, says so
	// of the pass before, or of half an hour without one: this one goes through everyone again
	const held: Calculation =
		run.calculation.kind === 'stuck' && run.calculation.reason == null
			? { kind: 'working' }
			: run.calculation;
	// a draft is worked out, and a run the law cannot work out waits for a change: neither has a pass
	if (held.kind !== 'working') return;
	const group = { pay_group_id: { eq: run.pay_group_id } };
	const offCycle = run.kind === 'OFF_CYCLE';
	const law = run.entity_id.settings_code;
	const { companies, found, paid } = yield* Effect.all(
		{
			companies: loadCompanies(ctx.query, law),
			// whom the run pays: everyone its pay group's terms name, or a run of it paid; off cycle, whom HR named
			found: ctx.query({
				employment: {
					where: offCycle ? { id: { in: [] } } : { terms: { some: group } },
					fields: ['employee_id'],
					limit: 10_000
				},
				payslip: {
					where: { payroll_run_id: { is: offCycle ? { id: { eq: id } } : group } },
					aggregate: { by: ['employee_id'], count: true },
					limit: 10_000
				}
			}),
			// the months each person was paid for under this law, whichever pay group or company paid them: a step works
			// every one of them out again
			paid: ctx.query({
				payslip: {
					where: {
						entity_id: { is: { settings_code: { eq: law } } },
						payroll_run_id: { is: { state: { eq: 'CLOSED' } } }
					},
					aggregate: { by: ['employee_id'], count: true },
					limit: 10_000
				}
			})
		},
		{ concurrency: 'unbounded' }
	);
	const everyone = new Set([
		...found.employment.rows.map((stint) => stint.employee_id),
		...found.payslip.rows.map(({ key }) => key.employee_id),
		...(offCycle
			? adhoc_catalog_entry.rows.flatMap((entry) => entry.employment_id?.employee_id ?? [])
			: [])
	]);
	const row = yield* Effect.fromResult(runOf(jsonObject({ ...run, entity_id: run.entity_id.id })));
	// what was closed since its payslips last stood can have paid anyone in it: everyone, from the first
	const stood = held.since;
	const behind =
		stood != null &&
		(companies.data.payroll_run ?? []).some(
			(other) =>
				other.state === 'CLOSED' &&
				other.entity_id === row.entity_id &&
				String(other.updated_at) > String(stood)
		);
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
	const closed = new Map(paid.payslip.rows.map(({ key, count }) => [key.employee_id, count]));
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
			stored: ctx.query({
				payslip: {
					where: { payroll_run_id: { eq: id }, employee_id: { in: page } },
					limit: 10_000
				}
			})
		},
		{ concurrency: 'unbounded' }
	);
	const slips = yield* Effect.suspend(() => Effect.fromResult(workOut(companies, data, row))).pipe(
		Effect.withSpan('payroll.workOut')
	);
	const before = new Map(stored.payslip.rows.map((slip) => [String(slip.employee_id), slip]));
	const create = [];
	const update = [];
	for (const slip of slips) {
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
	yield* ctx.act(
		{
			'payroll_run.update': [
				{
					target: { id, revision: run.revision },
					// a page's payslips and where the run then stands are one write: no run closes between its last page and
					// its being a draft again
					set: {
						state: calculation.kind === 'current' ? 'DRAFT' : 'PREPARING',
						calculation,
						...(create.length + update.length + gone.length === 0
							? {}
							: { payslips: { create, update, delete: gone } })
					}
				}
			]
		},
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
	'ordinary_wages',
	'employee_statutory',
	'tax_withheld'
] as const;
const written = (slip: CalculatedPayslip) => ({
	employee_id: idOf('employee_profile', slip.employee_id),
	employment_id: idOf('employment', slip.employment_id),
	entity_id: idOf('entity', slip.entity_id),
	period: slip.period,
	basic_earnings: AMOUNT.format(slip.basic_earnings),
	gross_earnings: AMOUNT.format(slip.gross_earnings),
	net_pay: AMOUNT.format(slip.net_pay),
	total_deductions: AMOUNT.format(slip.total_deductions),
	employer_cost: AMOUNT.format(slip.employer_cost),
	ordinary_wages: AMOUNT.format(slip.ordinary_wages),
	employee_statutory: AMOUNT.format(slip.employee_statutory),
	tax_withheld: AMOUNT.format(slip.tax_withheld),
	breakdown: jsonObject(slip.breakdown)
});
const sameSlip = (stored: Row<'payslip'>, slip: CalculatedPayslip) =>
	stored.employment_id === slip.employment_id &&
	stored.period === slip.period &&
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
	const { payroll_run } = yield* ctx.query({
		payroll_run: {
			where: { id: { in: ids }, state: { eq: 'PREPARING' } },
			fields: ['calculation', 'revision'],
			limit: 10_000
		}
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
		yield* ctx.act(
			{ 'payroll_run.update': marks },
			{ key: `${ctx.trigger.id}:${ctx.attempt}:stuck` }
		);
});
