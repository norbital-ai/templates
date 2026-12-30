import { Array as Arr, Effect } from 'effect';
import { PlainDate, type CarriedWrites, type EffectCtx, type Id } from '@norbital-ai/fuselage';
import type { JsonObject } from '../../../../../service/foundation/+service.js';
import { idOf, idsOf, queryRows, type Reader } from '../../../../../service/reads/io.js';
import { refId } from '../../../../../service/foundation/+service.js';
import {
	UNITS,
	accountsOf,
	apply,
	diff,
	ledgerKey,
	measureOf,
	pathOf,
	periodOf,
	without,
	type Accounts,
	type Movement,
	type Wanted
} from './core.js';
import { chainOf, partsIn } from '../../service/person.js';

export const LEAVE = 'leave_catalog_entry';

export const uniqueIds = (rows: readonly JsonObject[], field: string) => [
	...new Set(rows.flatMap((row) => (typeof row[field] === 'string' ? [row[field]] : [])))
];

/**
 * The only writer of the ledger and the balance. A record says what it should have posted, or a person's facts say what
 * they are owed, and `postings` works out the difference with its balance: the record's own write carries it (posting,
 * `onApproved`), and `settle` writes it for sync. Everything else here works out what should stand.
 */
export type Plan = {
	readonly source: string;
	readonly balance_id: string;
	readonly wanted: readonly Wanted[];
};
export type Ctx = Pick<
	EffectCtx<'employee_balance', 'create'>,
	'query' | 'create' | 'update' | 'import' | 'transaction' | 'today'
>;

/** Balances written by one read of a sync. */
const BATCH = 50;
/** What a ledger row moves: its operation says which way. */
export const movementOf = (row: JsonObject): Wanted => ({
	account: String(row.account),
	code: String(row.code),
	period: periodOf(row.period),
	measure: measureOf(row.measure),
	amount: (row.operation === 'DEDUCT' ? -1 : 1) * Number(row.amount ?? 0),
	unit: UNITS.find((unit) => unit === row.unit),
	effective_on: String(row.effective_on)
});
/** The rows these sources posted: `in` takes 1,000 values. */
export const postedBy = (sources: readonly string[]) => ({
	or: Array.from({ length: Math.max(1, Math.ceil(sources.length / 1000)) }, (_, at) => ({
		source: { in: sources.slice(at * 1000, (at + 1) * 1000) }
	}))
});
/** One source's rows on one balance. */
const planKey = (row: { readonly balance_id?: unknown; readonly source?: unknown }) =>
	`${String(row.balance_id)}\u0000${String(row.source)}`;
/**
 * What no source sync settles stands beside it: HR's manual adjustments, and the overtime a run owes as time off. A sync
 * reads them beside the balance.
 */
export const MANUAL = {
	or: [
		{ source: { like: 'manual:%' } },
		{ account: { eq: 'leave' }, source: { like: 'payroll_run:%' } }
	]
} as const;
/** What each balance holds of these rows, by balance id. */
export const heldBy = (rows: readonly JsonObject[]): ReadonlyMap<string, Accounts> =>
	new Map(
		[...Map.groupBy(rows, (row) => String(refId(row.balance_id)))].map(([balance, held]) => [
			balance,
			apply({}, held.map(movementOf))
		])
	);

/**
 * The stints of these people, each with its dated rows, its person and their dependants: the reads of one request.
 */
export const stintsRead = (
	read: Pick<
		Reader,
		'employment' | 'contract_terms' | 'statutory_parameters' | 'employee_profile' | 'dependant'
	>,
	people: readonly Id<'employee_profile'>[]
) => {
	const theirs = { employment_id: { is: { employee_id: { in: people } } } } as const;
	return {
		employment: read.employment({
			name: 'chain',
			where: { employee_id: { in: people } },
			omit: ['employee_id.employment'],
			limit: 10000
		}),
		contract_terms: read.contract_terms({ name: 'payroll', where: theirs, limit: 10000 }),
		statutory_parameters: read.statutory_parameters({
			name: 'payroll',
			where: theirs,
			limit: 10000
		}),
		employee_profile: read.employee_profile({
			name: 'payroll',
			where: { id: { in: people } },
			omit: ['employment'],
			limit: 10000
		}),
		dependant: read.dependant({
			name: 'payroll',
			where: { employee_id: { in: people } },
			limit: 10000
		})
	};
};
/** What `stintsRead` found: each stint with its rows, and the law code of each company they name. */
export const stintsOf = (found: Readonly<Record<string, readonly JsonObject[] | undefined>>) => {
	const { chain, lineage } = chainOf(found.employment ?? []);
	return { parts: partsIn({ ...found, employment: chain }), lineage };
};

/**
 * Asks the ledger's sync to look at these people again, once however often it is asked before the sync starts
 * (`ledgerKey`).
 */
export const syncSoon = (ctx: Pick<EffectCtx, 'schedule'>, people: Iterable<unknown>) => {
	const employees = idsOf('employee_profile', people);
	return employees.length === 0
		? Effect.void
		: ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) });
};

type LedgerRow = NonNullable<NonNullable<CarriedWrites['ledger_entry']>['create']>[number];
const FORMAT_AMOUNT = new Intl.NumberFormat('en', {
	useGrouping: false,
	maximumFractionDigits: 100
});
/**
 * A balance after these movements, and their ledger rows: the one place either is made. A window of `left` with nothing
 * standing in it is none of the balance's any more.
 */
export const moved = (
	balance: JsonObject,
	movements: readonly Movement[],
	left: readonly Movement[] = movements
) => {
	const id = idOf('employee_balance', balance.id);
	return {
		rows: movements.map(({ amount, effective_on, unit, ...row }): LedgerRow => ({
			...row,
			balance_id: id,
			operation: amount < 0 ? 'DEDUCT' : 'ADD',
			amount: FORMAT_AMOUNT.format(`${Math.abs(amount)}` as const),
			...(unit === undefined ? {} : { unit }),
			effective_on: PlainDate.unsafe(effective_on)
		})),
		balance: {
			target: { id, revision: Number(balance.revision) },
			set: { account: without(apply(accountsOf(balance.account), movements), left) }
		}
	};
};
/**
 * The ledger rows and balance moves that take each source from what it `posted` to what it should have, as a write
 * carries them; `balances` holds each plan's balance as read. A window its last source leaves is none of the balance's
 * any more. Repeating it carries nothing.
 */
export const carry = (
	plans: readonly Plan[],
	posted: readonly JsonObject[],
	balances: readonly JsonObject[]
) => {
	const held = Map.groupBy(posted, planKey);
	const due = Map.groupBy(plans, (plan) => plan.balance_id);
	const carried = balances.flatMap((row) => {
		const moves = (due.get(String(row.id)) ?? []).map(({ source, wanted }) => ({
			gone: wanted.length === 0,
			rows: diff(
				source,
				wanted,
				(held.get(planKey({ balance_id: row.id, source })) ?? []).map(movementOf)
			)
		}));
		const left = moves.flatMap(({ gone, rows }) => (gone ? rows : []));
		return moves.every(({ rows }) => rows.length === 0)
			? []
			: [
					moved(
						row,
						moves.flatMap(({ rows }) => rows),
						left
					)
				];
	});
	return {
		ledger_entry: { create: carried.flatMap(({ rows }) => rows) },
		employee_balance: { update: carried.map(({ balance }) => balance) }
	} satisfies CarriedWrites;
};

/**
 * The plans a balance does not hold yet, beside the rows no plan settles (`stands`): what it holds is not read again. A
 * period that has left the balance (`retired`) stays out of it.
 */
export const unsettled = (
	plans: readonly Plan[],
	stands: readonly Wanted[],
	accounts: Accounts,
	retired: (period: string) => boolean
): readonly Plan[] => {
	const due = new Map<string, number>();
	for (const row of [...plans.flatMap((plan) => plan.wanted), ...stands])
		due.set(pathOf(row), (due.get(pathOf(row)) ?? 0) + row.amount);
	return plans.filter(
		({ wanted }) =>
			wanted.length === 0 ||
			wanted.some((row) => {
				if (retired(row.period)) return false;
				const held = accounts[row.account]?.[row.code]?.[row.period]?.[row.measure] ?? 0;
				return Math.abs((due.get(pathOf(row)) ?? 0) - held) > 1e-8;
			})
	);
};

/** What balances hold, and what these sources posted to them. */
const settledSoFar = (
	{ query }: Pick<Ctx, 'query'>,
	balances: readonly string[],
	sources: readonly string[]
) => {
	const ids = idsOf('employee_balance', balances);
	return queryRows({
		ledger_entry: query.ledger_entry({
			name: 'row',
			where: { balance_id: { in: ids }, ...postedBy([...new Set(sources)]) },
			omit: ['note'],
			limit: 10000
		}),
		employee_balance: query.employee_balance({
			name: 'row',
			where: { id: { in: ids } },
			limit: BATCH
		})
	});
};

/**
 * Sync writes the difference in one commit, on what the ledger holds of each plan's source: every batch's read goes out
 * together. Repeating it writes nothing.
 */
export const settle = Effect.fn('ledger.settle')(function* (ctx: Ctx, plans: readonly Plan[]) {
	const byBalance = Map.groupBy(plans, (plan) => plan.balance_id);
	const found = yield* Effect.forEach(
		Arr.chunksOf([...byBalance], BATCH),
		(batch) =>
			settledSoFar(
				ctx,
				batch.map(([balance]) => balance),
				batch.flatMap(([, due]) => due.map((plan) => plan.source))
			),
		{ concurrency: 'unbounded' }
	);
	const { ledger_entry, employee_balance } = carry(
		plans,
		found.flatMap((one) => one.ledger_entry),
		found.flatMap((one) => one.employee_balance)
	);
	if (ledger_entry.create.length === 0) return;
	yield* ctx.transaction([
		ctx.create.ledger_entry(ledger_entry.create),
		ctx.update.employee_balance(employee_balance.update)
	]);
});

/** What records that are gone posted, inverted exactly: what their delete carries. */
export const inverted = (posted: readonly JsonObject[], balances: readonly JsonObject[]) =>
	carry(
		[...Map.groupBy(posted, planKey).values()].flatMap(([row]) =>
			row === undefined
				? []
				: [{ source: String(row.source), balance_id: String(row.balance_id), wanted: [] }]
		),
		posted,
		balances
	);
