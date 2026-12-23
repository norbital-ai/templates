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
import {
	loadCompanies,
	loadPeople,
	type CalculatedPayslip
} from '../data/model/payroll_run/service/run_loader.js';

/** Months of one person's one step works out: a page of people is as many as fit. */
const MONTHS_A_STEP = 240;
/** The pause before the next step: steps that start one another at once stop after eight, and after thirty a minute. */
const PAUSE_MS = 3_000;
/** How soon a run is looked at again that is waiting for approval, or that no pass is left to make a draft of. */
const CATCH_UP_MS = 5 * 60_000;
const ATTEMPTS = 3;

/** The records between a row a run reads and its person. A change to any other row it reads can reach anyone. */
const PERSON_ON: Readonly<Record<string, readonly string[]>> = {
	employment: [],
	dependant: [],
	roster_entry: ['employment_id'],
	leave_catalog_entry: ['employment_id'],
	leave_catalog_entry_day: ['leave_entry_id', 'employment_id'],
	claim_catalog_entry: ['employment_id'],
	adhoc_catalog_entry: ['employment_id'],
	loan_catalog_entry_repayment: ['employment_id'],
	contract_terms: ['employment_id'],
	statutory_parameters: ['employment_id'],
	ledger_entry: ['balance_id']
};

type Ctx = Pick<AutomationCtx, 'query' | 'act' | 'schedule' | 'now'> & {
	readonly trigger: {
		readonly id: string;
		readonly cause?: string;
		/** What a scheduled step was asked for under. */
		readonly key?: string | null;
	};
};
type People = readonly Id<'employee_profile'>[];

/**
 * Works out what an open run pays, and keeps it right until it is closed. Whatever pay is worked out from changes, every
 * open run is gone through again, for the people the change can reach, a page of them a step: every closed month as the
 * records now stand, and the run's own. Only what comes out differently is written, so going through it again is always
 * safe, and a draft no change touched is left as it was looked over.
 */
export default automation({
	description: 'automations.payroll_calculation.description',
	input: {
		/** The run to go through: every open one when left out. */
		run: { kind: 'ref', to: 'payroll_run', optional: true },
		/** Who is left to go through: everyone the run pays when left out. */
		people: { kind: 'ref', to: 'employee_profile', many: true, optional: true },
		/**
		 * When this pass began with everyone, or took the run out of being a draft: its last page makes it one again. A pass
		 * with none leaves that to the one that has it.
		 */
		since: { kind: 'instant', optional: true }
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
		{ model: 'jurisdiction_change' },
		{ model: 'statutory_finding', verbs: ['update'], changed: ['status'] },
		{
			model: 'obligation',
			verbs: ['update'],
			changed: ['state'],
			where: { occurrence_key: { like: 'recovery:%' } }
		}
	],
	batch: '10s',
	concurrency: { max: 1 },
	policies: ['payroll_execution'],
	retry: { attempts: ATTEMPTS, backoff: '10s' },
	run: function* ({ run, people, since }, ctx) {
		if (run == null) {
			const { trigger } = ctx;
			const reached =
				trigger.kind === 'system' && trigger.cause === 'write'
					? yield* reachedBy(ctx, trigger)
					: undefined;
			const { payroll_run } = yield* ctx.query({
				payroll_run: {
					where: { state: { ne: 'CLOSED' } },
					fields: ['id'],
					limit: 10_000,
					as_of: 'approved'
				}
			});
			// each change is a pass of its own: one that starts another over would never let a long one end
			yield* Effect.forEach(payroll_run.rows, ({ id }) => next(ctx, id, { people: reached }));
			return;
		}
		const pass = { people: people ?? undefined, since: since ?? undefined };
		yield* step(ctx, run, pass).pipe(
			// closed or deleted meanwhile
			Effect.catchTag('ActConflict', () => next(ctx, run, pass)),
			// a formula the law cannot work out: the draft waits for HR, and says so
			Effect.catchTag('Refusal', ({ message }) => stuck(ctx, run, message)),
			Effect.tapCause((cause) =>
				ctx.attempt < ATTEMPTS || Cause.hasInterruptsOnly(cause)
					? Effect.void
					: stuck(ctx, run, 'It failed. Ask for the failed run to be looked at.')
			)
		);
	}
});

/** What a pass has left: these people, or everyone. */
type Pass = {
	readonly people?: People | undefined;
	readonly since?: Instant | undefined;
};
/**
 * The pass's next step. It goes on under the key it began with: under another, each step is a run one deeper than the
 * last, and runs chain eight deep.
 */
const next = (ctx: Ctx, run: Id<'payroll_run'>, { people, since }: Pass) => {
	const at = Date.parse(ctx.now) + PAUSE_MS;
	const began = ctx.trigger.cause === 'schedule' ? ctx.trigger.key : null;
	return ctx.schedule(
		'payroll_calculation',
		{
			run,
			...(people === undefined ? {} : { people: [...people] }),
			...(since === undefined ? {} : { since })
		},
		{
			key: began == null || began === laterKey(run) ? `payroll_run:${run}:${at}` : began,
			at: Instant.fromEpochMillis(at)
		}
	);
};
/** Everyone again, in a while: one is enough, whatever asked for it. */
const laterKey = (run: Id<'payroll_run'>) => `payroll_run:${run}:later`;
const later = (ctx: Ctx, run: Id<'payroll_run'>) =>
	ctx.schedule(
		'payroll_calculation',
		{ run },
		{
			key: laterKey(run),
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
	// a deleted row says nothing of whose it was, and a list names at most a thousand
	if (overflow || verb === 'delete' || records.length > 1_000) return undefined;
	if (model === 'employee_profile') return idsOf('employee_profile', records);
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

/** Works a run out for the next page of its people, and writes what comes out differently. */
const step = Effect.fnUntraced(function* (ctx: Ctx, id: Id<'payroll_run'>, pass: Pass) {
	const { payroll_run, adhoc_catalog_entry, obligation } = yield* ctx.query({
		payroll_run: {
			where: { id: { eq: id } },
			limit: 1,
			// a run whose closing waits for approval is closed as it was asked for: agreed to, the next run pays what
			// changed meanwhile; sent back, it catches up
			as_of: 'approved',
			entity_id: { fields: ['settings_code'] }
		},
		// what HR named for an off-cycle run
		adhoc_catalog_entry: {
			where: { payroll_run_id: { eq: id } },
			fields: ['employment_id'],
			limit: 10_000,
			employment_id: { fields: ['employee_id'] }
		},
		obligation: openTasks(id)
	});
	const run = payroll_run.rows[0];
	if (run?.entity_id == null || run.state === 'CLOSED') return;
	if (run.$approval != null) return yield* later(ctx, id);
	// it was given up on: whom that pass had left is not known
	if (pass.people !== undefined && pass.since === undefined && obligation.rows.length > 0)
		return yield* next(ctx, id, {});
	const group = { pay_group_id: { eq: run.pay_group_id } };
	const offCycle = run.kind === 'OFF_CYCLE';
	const { companies, found } = yield* Effect.all(
		{
			companies: loadCompanies(ctx.query, run.entity_id.settings_code),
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
	const row = jsonObject({ ...run, entity_id: run.entity_id.id });
	const closedAfter = (at: string) =>
		(companies.data.payroll_run ?? []).some(
			(other) =>
				other.state === 'CLOSED' &&
				other.entity_id === row.entity_id &&
				String(other.updated_at) > at
		);
	let since = pass.since ?? (pass.people === undefined ? ctx.now : undefined);
	// what was closed since can have paid anyone in it
	const draft = run.state === 'DRAFT';
	const behind = draft && closedAfter(run.updated_at);
	if (pass.people !== undefined && (since === undefined ? behind : closedAfter(since)))
		return yield* next(ctx, id, {});
	const { months } = yield* monthsOf(companies, row);
	const span = [...months.map(({ attendance }) => attendance.from), run.salary_coverage.from];
	const ends = [...months.map(({ closes }) => closes), String(run.salary_coverage.to)];
	const wanted = pass.people === undefined ? undefined : new Set(pass.people);
	const people = [...everyone].filter((person) => wanted?.has(person) ?? true).toSorted();
	const own = months.filter(({ group }) => group === run.pay_group_id).length;
	const size = Math.max(1, Math.floor(MONTHS_A_STEP / Math.max(1, own)));
	const page = people.slice(0, size);
	const rest = people.slice(size);
	const { data, held } = yield* Effect.all(
		{
			data: loadPeople(ctx.query, page, {
				from: span.toSorted()[0] ?? '',
				to: ends.toSorted().at(-1) ?? ''
			}),
			held: ctx.query({
				payslip: {
					where: { payroll_run_id: { eq: id }, employee_id: { in: page } },
					limit: 10_000
				}
			})
		},
		{ concurrency: 'unbounded' }
	);
	const slips = yield* workOut(companies, data, row);
	const before = new Map(held.payslip.rows.map((slip) => [String(slip.employee_id), slip]));
	const create = [];
	const update = [];
	for (const slip of slips) {
		const stored = before.get(slip.employee_id);
		before.delete(slip.employee_id);
		if (stored === undefined) create.push(written(slip));
		else if (!sameSlip(stored, slip)) update.push({ target: stored, set: written(slip) });
	}
	const gone = [...before.values()];
	let open = { id, revision: run.revision, state: run.state };
	if (create.length + update.length + gone.length > 0 || behind) {
		const { records } = yield* ctx.act(
			{
				'payroll_run.update': [
					{
						target: open,
						// nobody closes it between here and its last page
						set: { state: 'PREPARING', payslips: { create, update, delete: gone } }
					}
				]
			},
			{ key: `${ctx.trigger.id}:payslips` }
		);
		// a run that was being prepared already is not written itself: only its payslips are
		const { revision } = records.find((record) => record.id === id) ?? open;
		open = { id, revision, state: 'PREPARING' };
		if (draft) since ??= ctx.now;
	}
	if (rest.length > 0) return yield* next(ctx, id, { people: rest, since });
	if (open.state !== 'PREPARING') return;
	if (since === undefined) return yield* later(ctx, id);
	yield* ctx.act(
		{
			'payroll_run.update': [{ target: open, set: { state: 'DRAFT' } }],
			...(obligation.rows.length === 0
				? {}
				: {
						'obligation.update': obligation.rows.map((target) => ({
							target,
							set: { state: 'FULFILLED' as const }
						}))
					})
		},
		{ key: `${ctx.trigger.id}:draft` }
	);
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

/** The open task that says why a run cannot be worked out. */
const openTasks = (run: Id<'payroll_run'>) =>
	({
		where: { occurrence_key: { like: `payroll_run:${run}:%` }, state: { eq: 'OPEN' } },
		fields: ['title', 'revision'],
		limit: 100
	}) as const;

/** A run that cannot be worked out is no draft: it waits, and a task says why until it can. */
const stuck = Effect.fnUntraced(function* (ctx: Ctx, id: Id<'payroll_run'>, why: string) {
	const { payroll_run, obligation } = yield* ctx.query({
		payroll_run: {
			where: { id: { eq: id }, state: { ne: 'CLOSED' } },
			fields: ['entity_id', 'run_number', 'period', 'state', 'revision'],
			limit: 1
		},
		obligation: openTasks(id)
	});
	const run = payroll_run.rows[0];
	if (run === undefined) return;
	const title = `Run ${run.run_number} (${run.period}) cannot be worked out: ${why}`;
	const told = obligation.rows[0];
	const writes = {
		...(run.state === 'DRAFT'
			? { 'payroll_run.update': [{ target: run, set: { state: 'PREPARING' as const } }] }
			: {}),
		...(told === undefined
			? {
					'obligation.create': [
						{ entity_id: run.entity_id, title, occurrence_key: `payroll_run:${id}:${ctx.now}` }
					]
				}
			: told.title === title
				? {}
				: { 'obligation.update': [{ target: told, set: { title } }] })
	};
	if (Object.keys(writes).length > 0) yield* ctx.act(writes, { key: `${ctx.trigger.id}:stuck` });
});
