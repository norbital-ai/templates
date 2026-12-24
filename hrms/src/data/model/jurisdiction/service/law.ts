import { inForce, ordered, type Change } from '../../../../lib/dated.js';
import { Deferred, Effect, Exit } from 'effect';
import type { ReadFailed } from '@norbital-ai/fuselage/errors';
import { LawBlocks, type LawRows } from '../../../../lib/contracts.js';
import { isJsonObject, type JsonObject, type Refusal } from '../../../../lib/foundation.js';
import { idOf, queryRows, refId, type Reader } from '../../../../lib/reads.js';

/** The families of a law whose members are rows, each keyed by its code. Every other family is a value per key. */
export const LAW_ROWS = [
	'subtotal',
	'allowance_catalog',
	'overtime_catalog',
	'statutory_contribution_catalog',
	'leave_catalog',
	'claim_catalog',
	'adhoc_catalog',
	'loan_catalog',
	'work_event_catalog',
	'workplace_case_catalog',
	'registered_rule',
	'registered_effect'
] as const satisfies readonly (keyof typeof LawRows)[];
export type LawFamily = (typeof LAW_ROWS)[number];
const LAW_ROW_SET: ReadonlySet<string> = new Set(LAW_ROWS);
const LAW_BLOCK_SET: ReadonlySet<string> = new Set(Object.keys(LawBlocks.fields));

/**
 * A law document is read three keys deep: family, row code, field. A row's `lookup` is read one key deeper, so a change
 * names only the lookup keys it changes. Below that a value is replaced whole.
 */
export const LAW_DEPTH = (path: readonly string[]): boolean =>
	path.length < 3 || (path.length === 3 && path[2] === 'lookup' && LAW_ROW_SET.has(path[0] ?? ''));

/**
 * A law as it stands on a day. `settings` is the jurisdiction with the law's own blocks (`LawBlocks`: `conversions`,
 * `ledger`, `deduction_cap`, `lookup`, `work_regions`, the two statutory parameter declarations); `rows` are each
 * family's rows (`LawRows`), every one carrying its `code`. A row names another by code: `subtotal`, `previous`,
 * `employer_cost_subtotal`. Nothing in a law has an id.
 */
export interface Law {
	readonly code: string;
	readonly on: string;
	readonly settings: JsonObject;
	readonly rows: Readonly<Record<LawFamily, readonly JsonObject[]>>;
	/** The change that last set each path (`family/code/field`): a value wrong since then is corrected on that row. */
	readonly set_by: Readonly<Record<string, string>>;
	/**
	 * What its changes hold that is no part of a law, by path: a key that names no block and no family (the
	 * jurisdiction's own `timezone` is one), a family or a row that is no record. `settings` and `rows` leave them out,
	 * and `checkLaw` refuses a law that has one.
	 */
	readonly strays: readonly string[];
}

/**
 * What `lawsOf` reads, to spread into a request. Name the codes: a law's chain is about 400 KB, and a workspace holds
 * every seeded jurisdiction, so only a sync over every company reads them all.
 */
export const lawRead = (codes: readonly string[]) =>
	({
		jurisdiction: { where: { code: { in: [...new Set(codes)] } }, limit: 20 },
		jurisdiction_change: {
			where: { jurisdiction_code: { in: [...new Set(codes)] } },
			fields: ['id', 'jurisdiction_code', 'effective_from', 'finding_id', 'law'],
			limit: 500,
			finding_id: { fields: ['status'] }
		}
	}) as const;

/** A change written by research is in force only while its finding is confirmed. */
export const standing = (row: JsonObject): boolean =>
	row.finding_id == null || (isJsonObject(row.finding_id) && row.finding_id.status === 'CONFIRMED');

export const changeOf = (row: JsonObject): Change => ({
	id: String(row.id),
	effective_from: String(row.effective_from),
	patch: isJsonObject(row.law) ? row.law : {}
});

/** The subtotals in the order of their chain, each after the one it names as `previous`: fewer than given where it breaks. */
export const chained = <Row extends Readonly<Record<string, unknown>>>(rows: readonly Row[]) => {
	const after = new Map<unknown, Row>(rows.map((row) => [row.previous ?? null, row]));
	const out: Row[] = [];
	for (let next = after.get(null); next !== undefined && out.length < rows.length;)
		(out.push(next), (next = after.get(next.code)));
	return out;
};

/**
 * The laws these rows hold, by code and day. A day before a law's first change answers to that first change, so a
 * record dated before the seed's start is still read under a law.
 */
export const lawsOf = (read: {
	readonly jurisdiction?: readonly JsonObject[];
	readonly jurisdiction_change?: readonly JsonObject[];
}): ((code: unknown, day: string) => Law | undefined) => {
	const heads = new Map((read.jurisdiction ?? []).map((row) => [String(row.code), row]));
	const chains = new Map<string, readonly Change[]>();
	for (const [key, rows] of Map.groupBy((read.jurisdiction_change ?? []).filter(standing), (row) =>
		String(row.jurisdiction_code)
	)) {
		chains.set(key, ordered(rows.map(changeOf)));
	}
	const held = new Map<string, Law | undefined>();
	return (code, day) => {
		const codeKey = String(code);
		const head = heads.get(codeKey);
		const chain = chains.get(codeKey);
		if (head === undefined || chain === undefined || chain.length === 0) return undefined;
		const first = chain[0]?.effective_from ?? day;
		const on = day < first ? first : day;
		// one fold per stretch between two changes, however many days ask
		let count = 0;
		for (const row of chain) {
			if (row.effective_from <= on) count++;
			else break;
		}
		const key = `${codeKey}/${count}`;
		if (held.has(key)) {
			const law = held.get(key);
			return law === undefined ? undefined : { ...law, on: day };
		}
		const { state, set_by } = inForce(chain, on, LAW_DEPTH);
		const strays = Object.keys(state).filter(
			(name) => !LAW_ROW_SET.has(name) && !LAW_BLOCK_SET.has(name)
		);
		const family = (name: LawFamily): readonly JsonObject[] => {
			const rows = state[name] ?? {};
			if (!isJsonObject(rows)) {
				strays.push(name);
				return [];
			}
			return Object.entries(rows).flatMap(([code, row]) => {
				if (isJsonObject(row)) return [{ ...row, code }];
				strays.push(`${name}/${code}`);
				return [];
			});
		};
		const { id: _id, ...jurisdiction } = head;
		const subtotals = family('subtotal');
		const linked = chained(subtotals);
		const law: Law = {
			code: codeKey,
			on: day,
			// the jurisdiction's own fields stand: no change of law holds one
			settings: {
				...Object.fromEntries(Object.entries(state).filter(([name]) => LAW_BLOCK_SET.has(name))),
				...jurisdiction
			},
			rows: {
				// a chain that breaks is shown as written: `subtotalChain` refuses it
				subtotal: linked.length === subtotals.length ? linked : subtotals,
				allowance_catalog: family('allowance_catalog'),
				overtime_catalog: family('overtime_catalog'),
				statutory_contribution_catalog: family('statutory_contribution_catalog'),
				leave_catalog: family('leave_catalog'),
				claim_catalog: family('claim_catalog'),
				adhoc_catalog: family('adhoc_catalog'),
				loan_catalog: family('loan_catalog'),
				work_event_catalog: family('work_event_catalog'),
				workplace_case_catalog: family('workplace_case_catalog'),
				registered_rule: family('registered_rule'),
				registered_effect: family('registered_effect')
			},
			set_by,
			strays
		};
		held.set(key, law);
		return law;
	};
};

type LawRows = Readonly<Record<'jurisdiction' | 'jurisdiction_change', readonly JsonObject[]>>;
type LawFailure = ReadFailed | Refusal;
type Laws = ReturnType<typeof lawsOf>;
const NO_LAW: LawRows = { jurisdiction: [], jurisdiction_change: [] };
/**
 * The laws each reader has read, by code, each folded once. A reader is one invocation's `ctx.query`: whoever asks again
 * in the invocation, beside the first asker or after it, reuses its read and folds, and nothing reaches the next one.
 */
const readLaws = new WeakMap<Reader, Map<string, Deferred.Deferred<Laws, LawFailure>>>();
/**
 * The laws these codes name, read and folded once per invocation. `ask` sends the caller's own request with `law`:
 * `lawRead` of `fresh`, the codes no asker of this reader has asked for. A code another asker reads is its answer. A
 * read that fails takes its codes back, so the next asker reads them again.
 */
export const lawsWith = Effect.fnUntraced(function* <A extends LawRows>(
	read: Reader,
	codes: Iterable<unknown>,
	ask: (law: ReturnType<typeof lawRead>, fresh: readonly string[]) => Effect.Effect<A, LawFailure>
) {
	const held = readLaws.get(read) ?? new Map<string, Deferred.Deferred<Laws, LawFailure>>();
	readLaws.set(read, held);
	const wanted = [...new Set([...codes].map(String))];
	const fresh = wanted.filter((code) => !held.has(code));
	const own = Deferred.makeUnsafe<Laws, LawFailure>();
	for (const code of fresh) held.set(code, own);
	const answers = wanted.map((code) => [code, held.get(code) ?? own] as const);
	const got = yield* Effect.suspend(() => ask(lawRead(fresh), fresh)).pipe(
		Effect.onExit((exit) => {
			if (Exit.isFailure(exit)) for (const code of fresh) held.delete(code);
			return Effect.asVoid(Deferred.done(own, Exit.map(exit, lawsOf)));
		})
	);
	const folds = new Map<string, Laws>();
	for (const [code, answer] of answers) folds.set(code, yield* Deferred.await(answer));
	return { got, laws: (code: unknown, day: string) => folds.get(String(code))?.(code, day) };
});
/** `lawsWith` with nothing else to read: no trip when every code is already read. */
export const lawsAt = (read: Reader, codes: Iterable<unknown>) =>
	lawsWith(read, codes, (law, fresh): Effect.Effect<LawRows, LawFailure> =>
		fresh.length === 0 ? Effect.succeed(NO_LAW) : queryRows(read, law)
	).pipe(Effect.map(({ laws }) => laws));

/**
 * The law each asker answers to: its company's jurisdiction as it stands on its day. Two reads, the companies' codes and
 * then their laws; one when the invocation has read those laws already.
 */
export const lawOn = Effect.fn('payroll.lawOn')(function* (
	read: Reader,
	asked: readonly { readonly entity: unknown; readonly on: unknown }[]
) {
	const entities = [...new Set(asked.flatMap(({ entity }) => refId(entity) ?? []))];
	if (entities.length === 0) return asked.map((): Law | undefined => undefined);
	const { entity: companies } = yield* queryRows(read, {
		entity: {
			where: { id: { in: entities.map((id) => idOf('entity', id)) } },
			fields: ['id', 'settings_code'],
			limit: 50
		}
	});
	const code = new Map(companies.map((row) => [String(row.id), row.settings_code]));
	const laws = yield* lawsAt(read, code.values());
	return asked.map(({ entity, on }) => laws(code.get(String(refId(entity))), String(on)));
});
