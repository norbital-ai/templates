import { PlainDate } from '@norbital-ai/fuselage/pure';
import { LAW_BLOCK_NAMES } from '../contracts/+service.ts';
import { corrected, inForce, opens, ordered, type Change, type Depth } from '../dated/+service.ts';
import { isJsonObject, jsonObject, type JsonObject } from '../foundation/+service.ts';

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
] as const;
export type LawFamily = (typeof LAW_ROWS)[number];

const LAW_ROW_SET: ReadonlySet<string> = new Set(LAW_ROWS);
const LAW_BLOCK_SET: ReadonlySet<string> = new Set(LAW_BLOCK_NAMES);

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

/** A `jurisdiction_change` row as law folding and law save planners read it. */
export interface LawChangeRow {
	readonly id: string;
	readonly effective_from: string;
	readonly finding_id?: { readonly status?: unknown } | null;
	readonly law: unknown;
}

/** A change written by research is in force only while its finding is confirmed. */
export const standing = (row: JsonObject): boolean =>
	row.finding_id == null || (isJsonObject(row.finding_id) && row.finding_id.status === 'CONFIRMED');

export const changeOf = (row: JsonObject | LawChangeRow): Change => ({
	id: String(row.id),
	effective_from: String(row.effective_from),
	patch: isJsonObject(row.law) ? row.law : {}
});

/** The changes the law is folded from: a change written by research counts only while its finding is confirmed. */
export const standingChanges = <T extends LawChangeRow>(chain: readonly T[]): readonly T[] =>
	chain.filter((row) => standing(jsonObject(row)));

/** A patch laid over the patch a change already holds; a `null` stays, for the fold to take the value away. */
export const merged = (
	held: JsonObject,
	patch: JsonObject,
	depth: Depth,
	prefix: readonly string[] = []
): JsonObject => ({
	...held,
	...Object.fromEntries(
		Object.entries(patch).map(([key, value]) => {
			const was = held[key];
			return [
				key,
				isJsonObject(value) && isJsonObject(was) && opens(depth, [...prefix, key])
					? merged(was, value, depth, [...prefix, key])
					: value
			];
		})
	)
});

/**
 * The writes of one save. `from` null: it was always so, and each value goes on the change that set it. A date: it
 * changes from then, on the change already written by hand for that date, else on a new one.
 */
export const lawWrites = <T extends LawChangeRow>(
	chain: readonly T[],
	law: Law,
	patch: JsonObject,
	from: string | null
) => {
	if (from === null) {
		const live = standingChanges(chain);
		const next = corrected(live.map(changeOf), law.set_by, patch, LAW_DEPTH);
		return {
			update: live.flatMap((row) => {
				const held = next.get(row.id);
				return held === undefined ? [] : [{ target: row, set: { law: held } }];
			}),
			create: []
		};
	}
	const same = chain.find((row) => row.effective_from === from && row.finding_id == null);
	return same === undefined
		? {
				update: [],
				create: [
					{ jurisdiction_code: law.code, effective_from: PlainDate.unsafe(from), law: patch }
				]
			}
		: {
				update: [{ target: same, set: { law: merged(changeOf(same).patch, patch, LAW_DEPTH) } }],
				create: []
			};
};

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
			return Object.entries(rows).flatMap(([rowCode, row]) => {
				if (isJsonObject(row)) return [{ ...row, code: rowCode }];
				strays.push(`${name}/${rowCode}`);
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
