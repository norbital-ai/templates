import {
	automation,
	Instant,
	new_id,
	type PlainDate,
	type AutomationCtx,
	type Id,
	type ReadAnswer,
	type Row
} from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import {
	correctionLines,
	monthLines,
	runLineFields,
	sameLines,
	settled,
	type OwnedLine,
	type Paid
} from '../lib/commission-run.js';
import { commissionRead, commissionTotals, readCommission } from '../lib/monthly-commission.js';
import { firstOfMonth } from '../lib/period.js';
import { currencyDigits, fixedDecimal } from '../lib/purchase-listing.js';

const runsRead = {
	commission_runs: {
		fields: ['revision', 'kind', 'period', 'status'],
		order_by: [{ period: 'asc' }],
		limit: 10_000,
		// closed only once its closing is agreed to
		as_of: 'approved'
	}
} as const;
type Run = ReadAnswer<typeof runsRead>['commission_runs']['rows'][number];
/** How soon a draft that missed a change while its closing waited looks again. */
const CATCH_UP_MS = 5 * 60_000;
/** Closed months one step works out. */
const MONTHS_A_STEP = 6;
/** The pause before the next step: runs that start one another at once stop after eight, and after thirty a minute. */
const PAUSE_MS = 3_000;
type Ctx = Pick<AutomationCtx, 'query' | 'act' | 'schedule' | 'now'>;
const personKey = (owner: string, currency: string) => `${owner}:${currency}`;

/**
 * Works out what a commission run pays, and keeps it right until it is closed. Whatever commission is counted from
 * changes, the open run is gone through again: every closed month, a few months a step, for what it has come to since it
 * was paid; then the run's own month; then the statements are added up. Only what comes out differently is written, so
 * going through it again is always safe, and a run nobody's change touched is left as it was looked over.
 */
export default automation({
	description: 'automations.commission_run.description',
	input: {
		/** `monthly` pays the month after the last one closed; `off_cycle` only corrects months already closed. */
		kind: { kind: 'enum', values: ['monthly', 'off_cycle'], default: 'monthly' },
		/** The first month commission is ever paid here for; later runs follow on from the last. */
		month: { kind: 'date', optional: true },
		/** The month a step works out. */
		step: { kind: 'date', optional: true }
	},
	// everything commission is counted from
	on: [
		{ model: 'source_payments' },
		{ model: 'transactions', where: { kind: { eq: 'invoice' } } },
		{ model: 'trade_lines', where: { direction: { eq: 'sales' }, kind: { eq: 'invoice' } } },
		{
			model: 'orders',
			verbs: ['update'],
			changed: ['linked', 'kingdee', 'currency', 'ordered_on', 'warehouse', 'party', 'owner'],
			where: { direction: { eq: 'sales' } }
		},
		{
			model: 'order_lines',
			verbs: ['update'],
			changed: ['product', 'product_code', 'product_name', 'unit']
		},
		{ model: 'parties', verbs: ['update'], changed: ['external_code'] },
		{ model: 'pricing_floors' },
		{ model: 'warehouses', verbs: ['update'], changed: ['group_code'] },
		{ model: 'commission_rules' },
		{ model: 'commission_overrides' },
		{ model: 'user_profiles' },
		{ model: 'sys_user', verbs: ['update'], changed: ['active'] }
	],
	// a step takes about a second: going through a run is done before the next change starts it over
	batch: '60s',
	concurrency: { max: 1 },
	policies: ['reports', 'commission'],
	run: function* (input, ctx) {
		const runs = (yield* ctx.query(runsRead)).commission_runs.rows;
		const first = runs.find(({ kind, status }) => kind === 'monthly' && status === 'closed');
		if (ctx.trigger.kind === 'system') {
			const run = runs.find(({ status }) => status !== 'closed');
			if (!run) return;
			// one waiting for a manager is agreed to as it was asked for: agreed to, the next run pays what changed
			// meanwhile; sent back, it catches up
			if (run.$approval)
				return yield* ctx.schedule(
					'commission_run',
					{},
					{ key: 'commission_run', at: Instant.fromEpochMillis(Date.parse(ctx.now) + CATCH_UP_MS) }
				);
			yield* workNext(ctx, run, runs, input.step ?? first?.period ?? run.period).pipe(
				// closed or noted on meanwhile
				Effect.catchTag('ActConflict', () => continues(ctx, first?.period ?? run.period))
			);
			return;
		}
		if (runs.some(({ status }) => status !== 'closed'))
			return yield* ctx.refuse('errors.commission_draft_open');
		const last = runs.findLast(({ kind }) => kind === 'monthly')?.period;
		let period = last;
		if (input.kind === 'monthly') {
			period = last ? firstOfMonth(last, 1) : input.month ? firstOfMonth(input.month) : undefined;
			if (period && period >= firstOfMonth(ctx.today))
				return yield* ctx.refuse('errors.commission_month_open');
		}
		if (!period)
			return yield* ctx.refuse(
				input.kind === 'monthly' ? 'errors.commission_first_month' : 'errors.commission_none_closed'
			);
		yield* ctx.act({
			'commission_runs.create': [
				{
					id: new_id('commission_runs'),
					kind: input.kind,
					period,
					prepared_by: ctx.trigger.actor.kind === 'member' ? ctx.trigger.actor.id : null,
					prepared_at: ctx.now
				}
			]
		});
		yield* continues(ctx, first?.period ?? period);
	}
});

/** The next step is a run of its own, so that a long history never outgrows one. A change starts the steps over. */
const continues = (ctx: Pick<Ctx, 'schedule' | 'now'>, step: PlainDate) =>
	ctx.schedule(
		'commission_run',
		{ step },
		{ key: 'commission_run', at: Instant.fromEpochMillis(Date.parse(ctx.now) + PAUSE_MS) }
	);

/** Works out the next months of the open run, and adds its statements up when none is left. */
const workNext = Effect.fnUntraced(function* (
	ctx: Ctx,
	run: Run,
	runs: readonly Run[],
	from: PlainDate
) {
	let open = run;
	let next = from;
	for (let worked = 0; worked < MONTHS_A_STEP && next <= run.period; worked++) {
		open = yield* workMonth(ctx, open, runs, next);
		next = firstOfMonth(next, 1);
	}
	if (next > run.period) yield* addUp(ctx, open);
	else yield* continues(ctx, next);
});

/** Works out one month of the open run, and answers the run as it left it. */
const workMonth = Effect.fnUntraced(function* (
	ctx: Ctx,
	run: Run,
	runs: readonly Run[],
	next: PlainDate
) {
	const own = run.kind === 'monthly' && next === run.period;
	const reader = { query: ctx.query };
	const request = commissionRead(next);
	const { receipts } = yield* readCommission(reader, request, yield* ctx.query(request), next, {
		commercial: false
	});
	const { commission_overrides, commission_statements, commission_lines } = yield* ctx.query({
		commission_overrides: {
			where: { period: { eq: next } },
			fields: ['owner', 'currency', 'amount', 'order', 'reason'],
			limit: 10_000,
			as_of: 'approved'
		},
		commission_statements: {
			where: { run: { eq: run.id } },
			fields: ['revision', 'owner', 'currency', 'invoices', 'earned'],
			limit: 10_000
		},
		commission_lines: {
			where: { statement: { is: { run: { eq: run.id } } }, period: { eq: next } },
			fields: ['revision', 'statement', ...runLineFields],
			limit: 10_000
		}
	});
	const lines = Map.groupBy(commission_lines.rows, ({ statement }) => statement);
	const wanted = Map.groupBy(
		own
			? monthLines(next, receipts, commission_overrides.rows)
			: correctionLines(
					next,
					receipts,
					commission_overrides.rows,
					yield* paidFor(
						ctx,
						next,
						runs.flatMap(({ id, status }) => (status === 'closed' ? [id] : []))
					)
				),
		({ owner, line }) => personKey(owner, line.currency)
	);
	const kept = new Map(
		commission_statements.rows.map((row) => [personKey(row.owner, row.currency), row])
	);
	const earned = new Map(
		own
			? commissionTotals(receipts).map((total) => [personKey(total.owner, total.currency), total])
			: []
	);
	const create = [];
	const update = [];
	for (const key of new Set([...kept.keys(), ...wanted.keys()])) {
		const statement = kept.get(key);
		const owned = wanted.get(key) ?? [];
		const said = owned.map(({ line }) => line);
		const total = earned.get(key);
		const figures = own
			? {
					invoices: total?.invoices ?? 0,
					earned: total ? fixedDecimal(total.amount, currencyDigits(total.currency)) : '0'
				}
			: null;
		const before = statement ? (lines.get(statement.id) ?? []) : [];
		if (statement === undefined) {
			const [first] = owned;
			if (first)
				create.push({
					owner: first.owner,
					currency: first.line.currency,
					...figures,
					lines: said
				});
		} else if (
			!sameLines(before, said) ||
			(figures &&
				(figures.invoices !== statement.invoices || !sameMoney(figures.earned, statement.earned)))
		)
			update.push({
				target: statement,
				set: { ...figures, lines: { delete: before, create: said } }
			});
	}
	if (create.length + update.length === 0) return run;
	const { records } = yield* ctx.act({
		'commission_runs.update': [
			{
				target: run,
				// nobody closes it between here and its statements being added up again
				set: { status: 'preparing', statements: { create, update } }
			}
		]
	});
	// a run that was being prepared already is not written itself: only its statements are
	const { revision } = records.find(({ id }) => id === run.id) ?? run;
	return { ...run, revision, status: 'preparing' as const };
});
const sameMoney = (a: string, b: string) =>
	BigDecimal.equals(BigDecimal.fromStringUnsafe(a), BigDecimal.fromStringUnsafe(b));

/** What closed runs paid for a month, an invoice line and a salesperson at a time. */
function* paidFor(ctx: Ctx, period: PlainDate, closed: readonly Id<'commission_runs'>[]) {
	const { commission_lines } = yield* ctx.query({
		commission_lines: {
			where: {
				period: { eq: period },
				status: { in: ['earned', 'adjustment'] },
				statement: { is: { run: { in: closed } } }
			},
			aggregate: {
				by: ['statement.owner', 'currency', 'subject', 'order', 'reference', 'product'],
				sum: ['amount']
			},
			limit: 10_000
		}
	});
	if (commission_lines.next)
		return yield* Effect.die(new Error(`more than 10,000 invoice lines were paid for ${period}`));
	return commission_lines.rows.flatMap(
		({ key: { 'statement.owner': owner, ...line }, sum }): readonly Paid[] =>
			owner === null ? [] : [{ ...line, owner, amount: sum?.amount ?? '0' }]
	);
}

const MONEY = ['adjustments', 'carried_in', 'amount', 'carried_out', 'to_recover'] as const;
type Figures = Pick<Row<'commission_statements'>, (typeof MONEY)[number] | 'unresolved'>;
const sameFigures = (a: Figures, b: Figures) =>
	a.unresolved === b.unresolved && MONEY.every((name) => sameMoney(a[name], b[name]));

/** Adds each statement up, with what the last run could not take back. */
const addUp = Effect.fnUntraced(function* (ctx: Ctx, run: Run) {
	const { statements, sums, waiting, last, active } = yield* Effect.all(
		{
			statements: ctx.query({
				commission_statements: {
					where: { run: { eq: run.id } },
					fields: ['revision', 'owner', 'currency', 'earned', 'unresolved', ...MONEY],
					limit: 10_000
				}
			}),
			sums: ctx.query({
				commission_lines: {
					where: { statement: { is: { run: { eq: run.id } } } },
					aggregate: { by: ['statement', 'status'], sum: ['amount'] },
					limit: 10_000
				}
			}),
			// an invoice line paid in two parts is one line to put right
			waiting: ctx.query({
				commission_lines: {
					where: { statement: { is: { run: { eq: run.id } } }, status: { eq: 'unresolved' } },
					aggregate: { by: ['statement', 'subject'] },
					limit: 10_000
				}
			}),
			last: ctx.query({
				commission_runs: {
					where: { status: { eq: 'closed' } },
					fields: ['prepared_at'],
					order_by: [{ prepared_at: 'desc' }],
					limit: 1,
					statements: {
						where: { carried_out: { lt: '0' } },
						fields: ['owner', 'currency', 'carried_out'],
						limit: 10_000
					}
				}
			}),
			active: ctx.query({
				sys_user: { where: { active: { eq: true } }, fields: ['active'], limit: 10_000 }
			})
		},
		{ concurrency: 'unbounded' }
	);
	const carried = new Map(
		(last.commission_runs.rows[0]?.statements ?? []).map((row) => [
			personKey(row.owner, row.currency),
			row
		])
	);
	const summed = Map.groupBy(sums.commission_lines.rows, ({ key }) => key.statement);
	const unresolved = Map.groupBy(waiting.commission_lines.rows, ({ key }) => key.statement);
	const working = new Set(active.sys_user.rows.map(({ id }) => id));
	const update = [];
	const gone = [];
	const held = new Set<string>();
	for (const row of statements.commission_statements.rows) {
		const person = personKey(row.owner, row.currency);
		const carried_in = carried.get(person)?.carried_out ?? '0';
		const lines = summed.get(row.id) ?? [];
		if (lines.length === 0 && !carried.has(person)) {
			gone.push(row);
			continue;
		}
		held.add(person);
		const adjustments = lines.find(({ key }) => key.status === 'adjustment')?.sum?.amount ?? '0';
		const figures = {
			adjustments,
			carried_in,
			unresolved: unresolved.get(row.id)?.length ?? 0,
			...settled({ ...row, adjustments, carried_in }, working.has(row.owner))
		};
		if (!sameFigures(row, figures)) update.push({ target: row, set: figures });
	}
	// whoever only has something carried keeps it: the next run looks no further back than this one
	const create = [...carried]
		.filter(([person]) => !held.has(person))
		.map(([, { owner, currency, carried_out: carried_in }]) => ({
			owner,
			currency,
			carried_in,
			...settled({ currency, earned: '0', adjustments: '0', carried_in }, working.has(owner))
		}));
	if (run.status === 'preparing' || create.length + update.length + gone.length > 0)
		yield* ctx.act({
			'commission_runs.update': [
				{ target: run, set: { status: 'draft', statements: { create, update, delete: gone } } }
			]
		});
});
