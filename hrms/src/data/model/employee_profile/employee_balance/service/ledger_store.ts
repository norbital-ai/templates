import { Effect, Schema } from 'effect';
import {
	id_of,
	PlainDate,
	type CarriedWrites,
	type EffectCtx,
	type Id
} from '@norbital-ai/fuselage';
import { Refusal, addDays, isJsonObject, type JsonObject } from '../../../../../lib/foundation.js';
import { idOf, idsOf, objectValue, queryRows, type Reader } from '../../../../../lib/reads.js';
import {
	accountsOf,
	apply,
	diff,
	measureOf,
	pathOf,
	periodOf,
	eventsOf,
	periodOn,
	type Accounts,
	type Movement,
	type PeriodKey,
	type PersistedMovement,
	type Unit,
	type Wanted
} from './core.js';
import {
	PARAMETER_FIELDS,
	PROFILE_FIELDS,
	STINT_FIELDS,
	TERM_FIELDS,
	chainOf,
	employmentOn,
	isExit,
	partsIn,
	startsOf
} from '../../service/person.js';
import { lawsAt } from '../../../jurisdiction/service/law.js';

export const LEAVE = 'leave_catalog_entry';

export const uniqueIds = (rows: readonly JsonObject[], field: string) => [
	...new Set(rows.flatMap((row) => (typeof row[field] === 'string' ? [row[field]] : [])))
];

/** A check's verdict as the write's refusal: the check says why in its own words. */
export const refuse = (problem: string | undefined) =>
	problem === undefined ? Effect.void : Effect.fail(new Refusal({ message: problem }));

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
export type Ctx = Pick<EffectCtx, 'act' | 'query' | 'today'>;

export const BATCH = 50;
export const FIELDS = [
	'balance_id',
	'source',
	'operation',
	'account',
	'code',
	'period',
	'measure',
	'amount',
	'unit',
	'effective_on'
] as const;
export const unitOf = (value: unknown): Unit | undefined =>
	value === 'DAY' ||
	value === 'CALENDAR_DAY' ||
	value === 'HOUR' ||
	value === 'MONEY' ||
	value === 'COUNT'
		? value
		: undefined;
export const movementOf = (row: JsonObject): Omit<Movement, 'source'> => ({
	account: String(row.account),
	code: String(row.code),
	period: periodOf(row.period),
	measure: measureOf(row.measure),
	operation: row.operation === 'DEDUCT' ? 'DEDUCT' : row.operation === 'REMOVE' ? 'REMOVE' : 'ADD',
	amount: Number(row.amount ?? 0),
	unit: unitOf(row.unit),
	effective_on: String(row.effective_on)
});
/** The rows these sources posted: `in` takes 1,000 values. */
export const postedBy = (sources: readonly string[]) => ({
	or: Array.from({ length: Math.max(1, Math.ceil(sources.length / 1000)) }, (_, at) => ({
		source: { in: sources.slice(at * 1000, (at + 1) * 1000) }
	}))
});
const planKey = (balance: string, source: string) => `${balance}\u0000${source}`;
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
		[...Map.groupBy(rows, (row) => String(row.balance_id))].map(([balance, held]) => [
			balance,
			apply(
				{},
				held.map((row) => ({ ...movementOf(row), source: String(row.source) }))
			)
		])
	);

/** What a dated row holds beside the fields of its family. */
const DATED = ['id', 'employment_id', 'effective_from', 'clears'] as const;
/**
 * The stints of these people, each with its dated rows, its person and their dependants: the layers of one request.
 */
export const stintsRead = (people: readonly Id<'employee_profile'>[]) =>
	({
		employment: {
			where: { employee_id: { in: people } },
			fields: [...STINT_FIELDS],
			limit: 10000,
			entity_id: { fields: ['settings_code'] }
		},
		contract_terms: {
			where: { employment_id: { is: { employee_id: { in: people } } } },
			fields: [...DATED, 'signed_on', ...TERM_FIELDS],
			limit: 10000
		},
		statutory_parameters: {
			where: { employment_id: { is: { employee_id: { in: people } } } },
			fields: [...DATED, ...PARAMETER_FIELDS],
			limit: 10000
		},
		employee_profile: { where: { id: { in: people } }, fields: [...PROFILE_FIELDS], limit: 10000 },
		dependant: { where: { employee_id: { in: people } }, limit: 10000 }
	}) as const;
/** The laws the companies of these stints follow (`stintsRead` reads each stint's company code): reuses the invocation cache. */
const lawsFrom = (read: Reader, stints: readonly JsonObject[]) =>
	lawsAt(
		read,
		stints.flatMap((row) =>
			isJsonObject(row.entity_id) ? [String(row.entity_id.settings_code)] : []
		)
	);
/** What `stintsRead` found: each stint with its rows, and the law code of each company they name. */
export const stintsOf = (found: Readonly<Record<string, readonly JsonObject[] | undefined>>) => {
	const { chain, lineage } = chainOf(found.employment ?? []);
	return { parts: partsIn({ ...found, employment: chain }), lineage };
};
export const covers = (range: unknown, on: string) => {
	const { from, to } = objectValue(range);
	return String(from) <= on && (typeof to !== 'string' || on <= to);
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
	const create: LedgerRow[] = [];
	const update: BalanceMove[] = [];
	const carried = {
		ledger_entry: { create },
		employee_balance: { update }
	} satisfies CarriedWrites;
	const held = Map.groupBy(posted, (row) => planKey(String(row.balance_id), String(row.source)));
	const moves = new Map<string, PersistedMovement[]>();
	const left = new Map<string, PersistedMovement[]>();
	for (const plan of plans) {
		const movements = diff(
			plan.source,
			plan.wanted,
			(held.get(planKey(plan.balance_id, plan.source)) ?? []).map(movementOf)
		);
		for (const rows of plan.wanted.length === 0 ? [moves, left] : [moves])
			if (movements.length > 0)
				rows.set(plan.balance_id, [...(rows.get(plan.balance_id) ?? []), ...movements]);
	}
	for (const row of balances) {
		const movements = moves.get(String(row.id));
		if (movements === undefined) continue;
		const balanceId = balanceIdOf(String(row.id));
		carried.ledger_entry.create.push(...movements.map((move) => ledgerRow(balanceId, move)));
		const account = apply(accountsOf(row.account), movements);
		const emptied = (left.get(String(row.id)) ?? []).flatMap((move) => {
			const window = account[move.account]?.[move.code]?.[move.period] ?? {};
			return Object.values(window).every((amount) => amount === 0)
				? Object.keys(window).map((measure) => ({
						...move,
						measure: measureOf(measure),
						operation: 'REMOVE' as const,
						amount: 0
					}))
				: [];
		});
		carried.employee_balance.update.push({
			target: { id: balanceId, revision: Number(row.revision) },
			set: { account: apply(account, emptied) }
		});
	}
	return carried;
};
type LedgerRow = NonNullable<NonNullable<CarriedWrites['ledger_entry']>['create']>[number];
type BalanceMove = {
	readonly target: { readonly id: Id<'employee_balance'>; readonly revision: number };
	readonly set: { readonly account: Accounts };
};
const FORMAT_AMOUNT = new Intl.NumberFormat('en', {
	useGrouping: false,
	maximumFractionDigits: 100
});
const balanceIdOf = Schema.decodeUnknownSync(id_of('employee_balance'));
const ledgerRow = (balance: Id<'employee_balance'>, row: PersistedMovement): LedgerRow => ({
	balance_id: balance,
	operation: row.operation,
	account: row.account,
	code: row.code,
	period: row.period,
	measure: row.measure,
	amount: FORMAT_AMOUNT.format(`${row.amount}` as const),
	...(row.unit === undefined ? {} : { unit: row.unit }),
	effective_on: PlainDate.unsafe(row.effective_on),
	source: row.source
});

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

/**
 * Sync writes the difference in batches of balances: every batch's read goes out together, then one write each.
 * Repeating it writes nothing.
 */
export const settle = Effect.fn('ledger.settle')(function* (ctx: Ctx, plans: readonly Plan[]) {
	const balances = [...new Set(plans.map((plan) => plan.balance_id))];
	const batches = Array.from({ length: Math.ceil(balances.length / BATCH) }, (_, at) => {
		const chunk = balances.slice(at * BATCH, (at + 1) * BATCH);
		const chunkSet = new Set(chunk);
		return { chunk, due: plans.filter((plan) => chunkSet.has(plan.balance_id)) };
	});
	// a batch's write moves only its own balances: no batch's read waits on another's write
	const read = yield* Effect.all(
		batches.map(({ chunk, due }) =>
			queryRows(ctx.query, {
				ledger_entry: {
					where: {
						balance_id: { in: idsOf('employee_balance', chunk) },
						...postedBy([...new Set(due.map((plan) => plan.source))])
					},
					fields: FIELDS,
					limit: 10000
				},
				employee_balance: {
					where: { id: { in: idsOf('employee_balance', chunk) } },
					fields: ['account', 'revision'],
					limit: BATCH
				}
			}).pipe(Effect.map((found) => ({ due, found })))
		),
		{ concurrency: 'unbounded' }
	);
	const ledgerCreate = [];
	const balanceUpdate = [];
	for (const { due, found } of read) {
		const { ledger_entry, employee_balance } = carry(
			due,
			found.ledger_entry,
			found.employee_balance
		);
		if (ledger_entry.create.length === 0) continue;
		ledgerCreate.push(...ledger_entry.create);
		balanceUpdate.push(...employee_balance.update);
	}
	if (ledgerCreate.length === 0) return;
	yield* ctx.act({
		'ledger_entry.create': ledgerCreate,
		'employee_balance.update': balanceUpdate
	});
});

/** What records that are gone posted, inverted exactly: what their delete carries. */
export const inverted = (posted: readonly JsonObject[], balances: readonly JsonObject[]) =>
	carry(
		[
			...new Map(
				posted.map((row) => [
					planKey(String(row.balance_id), String(row.source)),
					{ source: String(row.source), balance_id: String(row.balance_id), wanted: [] }
				])
			).values()
		],
		posted,
		balances
	);

/** What HR adjusts by hand: a leave row's entitled days, in half days, or hours on a row that counts in hours, or a claim row's limit. */
const ADJUSTABLE = {
	leave: { measure: 'entitled', units: ['DAY', 'HOUR'] },
	claim: { measure: 'limit', units: ['MONEY'] }
} as const;
const ADJUSTMENT_SHAPE =
	"A manual adjustment adds to or takes from a leave row's entitled days (in half days, or hours where the row counts in hours) or a claim row's limit, on a date, with a note naming its cause. Its period and source are worked out, never typed.";
/**
 * HR's manual adjustment of a balance, written on the employee profile: each row moves one leave or claim row of the
 * law in force for the person on its date, in that row's window holding the date. Its `period` and `source`
 * (`manual:<row id>`) are worked out here; the balance move rides in the same write.
 */
export const manualAdjustments = Effect.fn('ledger.manualAdjustments')(function* (
	read: Reader,
	rows: readonly JsonObject[]
) {
	const refuse = (message: string) => Effect.fail(new Refusal({ message }));
	for (const row of rows) {
		const shape =
			row.account === 'leave' || row.account === 'claim' ? ADJUSTABLE[row.account] : undefined;
		const amount = Number(row.amount);
		if (
			shape === undefined ||
			row.measure !== shape.measure ||
			!shape.units.some((unit) => unit === row.unit) ||
			(row.operation !== 'ADD' && row.operation !== 'DEDUCT') ||
			!(amount > 0) ||
			(row.unit === 'DAY' && !Number.isInteger(amount * 2)) ||
			row.period != null ||
			row.source != null ||
			typeof row.note !== 'string' ||
			row.note.trim() === ''
		)
			return yield* refuse(ADJUSTMENT_SHAPE);
	}
	const { employee_balance: balances = [] } = yield* queryRows(read, {
		employee_balance: {
			where: { id: { in: idsOf('employee_balance', uniqueIds(rows, 'balance_id')) } },
			fields: ['employee_id', 'account', 'revision'],
			limit: 10000
		}
	});
	const people = idsOf('employee_profile', uniqueIds(balances, 'employee_id'));
	const found = yield* queryRows(read, stintsRead(people));
	const laws = yield* lawsFrom(read, found.employment);
	const { parts, lineage } = stintsOf(found);
	const chain = parts.map((held) => held.stint);
	const balance = new Map(balances.map((row) => [String(row.id), row]));
	const keys: { readonly period: PeriodKey; readonly source: string }[] = [];
	const moves = new Map<string, Movement[]>();
	for (const row of rows) {
		const date = String(row.effective_on);
		const held = balance.get(String(row.balance_id));
		const own = parts.find(
			({ stint }) => stint.employee_id === held?.employee_id && covers(stint.effective_range, date)
		);
		if (held === undefined || own === undefined)
			return yield* refuse(`No employment of this person covers ${date}.`);
		const { stint } = own;
		const law = laws(lineage.get(String(stint.entity_id)), date);
		const target = law?.rows[row.account === 'claim' ? 'claim_catalog' : 'leave_catalog'].find(
			(item) => item.code === row.code
		);
		if (law === undefined || target === undefined)
			return yield* refuse(
				`${String(row.code)} is not a ${String(row.account)} row of the law in force on ${date}.`
			);
		// a leave row counts in days, or in hours where it says so
		if (
			row.account === 'leave' &&
			row.unit !== (objectValue(target.lookup).unit === 'HOUR' ? 'HOUR' : 'DAY')
		)
			return yield* refuse(ADJUSTMENT_SHAPE);
		const contract = employmentOn(own, date);
		const period = periodOn(
			objectValue(target.lookup),
			{
				scope: law.code,
				started: startsOf(contract, chain, lineage).service_started_on,
				events: eventsOf(contract)
			},
			date
		);
		const source = `manual:${String(row.id)}`;
		keys.push({ period, source });
		moves.set(held.id, [
			...(moves.get(held.id) ?? []),
			{ ...movementOf({ ...row, period }), source }
		]);
	}
	const onApproved = {
		employee_balance: {
			update: [...moves].map(([id, movements]): BalanceMove => {
				const held = balance.get(id);
				return {
					target: { id: idOf('employee_balance', id), revision: Number(held?.revision) },
					set: { account: apply(accountsOf(held?.account), movements) }
				};
			})
		}
	} satisfies CarriedWrites;
	return { keys, onApproved };
});
