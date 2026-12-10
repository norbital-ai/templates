import { PlainDate, type CarriedWrites, type Id } from '@norbital-ai/fuselage';
import { Effect, Option, Schema } from 'effect';
import { amendmentsOf } from '../../payroll_run/service/amendments.js';
import { reachOf, type Change } from '../../../../lib/dated.js';
import { decodeDeductionCap } from '../../../../lib/deduction_cap.js';
import {
	LAW_DEPTH,
	LAW_ROWS,
	changeOf,
	lawRead,
	lawsOf,
	standing,
	type Law,
	type LawFamily
} from './law.js';
import { paidShareOf, statutoryOrder, subtotalChain } from '../../payroll_run/service/engine.js';
import { checkExpression } from './expressions.js';
import {
	getErrorMessage,
	isDynObject,
	isJsonObject,
	Refusal,
	stableJson,
	type JsonObject
} from '../../../../lib/foundation.js';
import { paramsFor } from './params/index.js';
import { programOf } from './programs.js';
import { type Reader, idsOf, queryRows } from '../../../../lib/reads.js';
import { unreadable } from './rule_reads.js';

/** A conversion arm is a union in use: only FIXED owns its divisor; no other arm may carry it. */
const conversionArmError = (row: {
	readonly conversions?: unknown;
	readonly code?: unknown;
}): string | undefined => {
	const conversions = row.conversions;
	if (!isDynObject(conversions)) return undefined;
	for (const [name, unit] of [
		['day', 'days'],
		['hour', 'hours']
	] as const) {
		const value = conversions[name];
		if (!isDynObject(value)) continue;
		const fixed = value.basis === 'FIXED';
		const divisor = value[unit];
		const code = String(row.code ?? 'settings');
		if (fixed && (typeof divisor !== 'number' || divisor <= 0))
			return `${code}: conversions.${name} FIXED requires a positive ${unit}.`;
		if (!fixed && divisor !== undefined)
			return `${code}: conversions.${name}.${unit} belongs only to FIXED.`;
	}
	return undefined;
};

/** The families whose expressions run on the chain: a subtotal one of them reads is a subtotal of this law. */
const ON_CHAIN: readonly LawFamily[] = [
	'subtotal',
	'allowance_catalog',
	'overtime_catalog',
	'statutory_contribution_catalog',
	'leave_catalog',
	'claim_catalog',
	'adhoc_catalog',
	'loan_catalog'
];

const checkRow = (family: LawFamily, row: JsonObject, subtotals: ReadonlySet<string>): void => {
	const code = String(row.code ?? 'row');
	if (row.lookup !== undefined && (row.lookup === null || typeof row.lookup !== 'object'))
		throw new Refusal({ message: `${family}: ${code}: lookup must be an object.` });
	const program = programOf(family);
	for (const field of [
		'calculation',
		'eligibility',
		'conversion',
		'paid_share',
		'payout',
		'employee_amount',
		'employer_amount',
		'condition',
		'validate',
		'effects'
	] as const) {
		const source = row[field];
		if (typeof source !== 'string' || source.trim() === '') continue;
		try {
			checkExpression(
				source,
				'CALCULATION',
				ON_CHAIN.includes(family) ? subtotals : undefined,
				program?.roots
			);
		} catch (error) {
			throw new Refusal({ message: `${family}: ${code}.${field}: ${getErrorMessage(error)}` });
		}
	}
	// a stated share is refused here, before any run: a leave day pays 0 to 1 of a normal day
	if (family === 'leave_catalog' && Number.isFinite(Number(row.paid_share)))
		paidShareOf(row, () => ({}));
	const schema = paramsFor(family, code);
	if (schema !== undefined) {
		try {
			Schema.decodeUnknownSync(schema)(row.lookup ?? {});
		} catch (error) {
			throw new Refusal({
				message: `${family}: ${code}: params do not match the family shape: ${String(error)}`
			});
		}
	}
	// an effect writes its records with one verb to one model: one that names neither would never write them
	if (family === 'registered_effect') {
		if (!['create', 'update', 'delete'].includes(String(row.target_action)))
			throw new Refusal({
				message: `${family}: ${code}: target_action must be create, update or delete.`
			});
		if (typeof row.target_collection !== 'string' || row.target_collection === '')
			throw new Refusal({
				message: `${family}: ${code}: target_collection names the model it writes.`
			});
	}
	// a declared read names a model a rule may read and a key to find its rows by: no law reads a whole table
	if ((family === 'registered_rule' || family === 'registered_effect') && isJsonObject(row.reads))
		for (const [model, layer] of Object.entries(row.reads)) {
			if (LAW_ROWS.some((rows) => rows === model) || !isJsonObject(layer)) continue;
			const where = isJsonObject(layer.where) ? Object.keys(layer.where) : [];
			const problem =
				model === 'employment'
					? where.length === 1 && ['id', 'employee_id', 'entity_id'].includes(where[0] ?? '')
						? undefined
						: 'employment: an employment is read by id, person or company.'
					: unreadable(model, layer);
			if (problem !== undefined) throw new Refusal({ message: `${family}: ${code}: ${problem}` });
		}
	// a row posts to a checkpoint of its own law: no key holds this, so the write does
	if (family !== 'subtotal')
		for (const field of ['subtotal', 'employer_cost_subtotal'] as const)
			if (row[field] != null && !subtotals.has(String(row[field])))
				throw new Refusal({
					message: `${family}: ${code}: ${field} ${String(row[field])} is not a subtotal of this law.`
				});
};

/**
 * A law as it stands on one day holds together: expressions parse and read only their family's roots, the subtotal
 * chain is linear, statutory dependencies are acyclic, row params match their family's shape, a leave share is 0 to 1,
 * the conversion arms agree, and every row posts to a subtotal of the law. Throws the first `Refusal`. `seen` carries
 * the rows already checked, so a row a later day leaves as it was is checked once.
 */
export const checkLaw = (law: Law, seen: Set<string> = new Set()): void => {
	const arm = conversionArmError({ conversions: law.settings.conversions, code: law.code });
	if (arm !== undefined) throw new Refusal({ message: arm });
	const cap = law.settings.deduction_cap;
	if (cap !== undefined && cap !== null) {
		const decoded = decodeDeductionCap(cap);
		if (Option.isNone(decoded) || (decoded.value.raised?.share ?? 1) < decoded.value.share)
			throw new Refusal({
				message: `${law.code}: deduction_cap needs a share from 0 to 1, its exempt codes, and a raised share no lower than it.`
			});
	}
	const subtotals = new Set(subtotalChain(law.rows.subtotal).map((row) => String(row.code)));
	const backPay = isDynObject(law.settings.conversions)
		? law.settings.conversions.back_pay
		: undefined;
	if (
		backPay !== undefined &&
		backPay !== null &&
		backPay !== true &&
		(typeof backPay !== 'string' || !subtotals.has(backPay))
	)
		throw new Refusal({
			message: `${law.code}: conversions.back_pay must be true or a subtotal of this law.`
		});
	statutoryOrder(law.rows.statutory_contribution_catalog);
	const chain = [...subtotals].join();
	for (const family of LAW_ROWS)
		for (const row of law.rows[family]) {
			const key = `${family}/${chain}/${JSON.stringify(row)}`;
			if (seen.has(key)) continue;
			checkRow(family, row, subtotals);
			seen.add(key);
		}
};

/**
 * What payroll never prices from: a row's citations and wording, the two statutory parameter declarations, and the
 * rules and effects registered on a write, which run when it is made and never again.
 */
const priced = (path: string): boolean => {
	const [family, , field] = path.split('/');
	if (
		family === 'employee_statutory_parameters' ||
		family === 'entity_statutory_parameters' ||
		family === 'registered_rule' ||
		family === 'registered_effect'
	)
		return false;
	return !(
		LAW_ROWS.some((rows) => rows === family) &&
		(field === 'references' || field === 'description' || field === 'name')
	);
};

/** The families whose entries name a catalogue row by code: a row with entries dated on or after its removal stays. */
const ENTRY_FAMILIES = [
	'leave_catalog',
	'claim_catalog',
	'adhoc_catalog',
	'loan_catalog',
	'workplace_case_catalog',
	'work_event_catalog'
] as const satisfies readonly LawFamily[];

const firstOf = (rows: readonly Change[]): string | undefined =>
	rows.toSorted(
		(a, b) => a.effective_from.localeCompare(b.effective_from) || a.id.localeCompare(b.id)
	)[0]?.id;

/**
 * A write to the changes of these laws, checked where a seal checked. `rewrite` turns the stored changes (as
 * `lawRead` answers them) into the changes the write leaves. Each law is folded on the earliest day the write
 * touches and at every later change date and must hold on each (`checkLaw`); its first change stays its first; and no
 * catalogue code an entry dated in that span names is taken away. Answers the amendment rows of the paid periods the
 * write reaches, for the write to carry. A change not in force (research's, until its finding is confirmed) is neither
 * checked nor reaches anything.
 */
export const lawWrite = Effect.fn('payroll.lawWrite')(function* (
	read: Reader,
	codes: readonly string[],
	rewrite: (stored: readonly JsonObject[]) => readonly JsonObject[]
) {
	const got = yield* queryRows(read, {
		...lawRead(codes),
		entity: {
			where: { settings_code: { in: [...new Set(codes)] } },
			fields: ['id', 'settings_code'],
			limit: 10000
		}
	});
	const stored = got.jurisdiction_change ?? [];
	const next = rewrite(stored);
	const was = lawsOf(got);
	const now = lawsOf({ ...got, jurisdiction_change: next });
	const seen = new Set<string>();
	// each law's companies and the codes each entry family loses there, and the spans its write reaches: asked of
	// storage once, after every law is checked
	const asked: {
		readonly entities: readonly Id<'entity'>[];
		readonly lost: ReadonlyMap<LawFamily, { readonly codes: Set<string>; readonly from: string }>;
	}[] = [];
	const spans: { readonly entity: string; readonly from: string; readonly to: string | null }[] =
		[];
	for (const code of new Set(codes)) {
		const of = (rows: readonly JsonObject[]) =>
			rows.filter((row) => row.jurisdiction_code === code && standing(row)).map(changeOf);
		const before = of(stored);
		const after = of(next);
		const prior = new Map(before.map((row) => [row.id, row]));
		const post = new Map(after.map((row) => [row.id, row]));
		const written = [...new Set([...prior.keys(), ...post.keys()])].filter((id) => {
			const a = prior.get(id);
			const b = post.get(id);
			return (
				a === undefined ||
				b === undefined ||
				a.effective_from !== b.effective_from ||
				stableJson(a.patch) !== stableJson(b.patch)
			);
		});
		if (written.length === 0) continue;
		if (before.length > 0 && after.length > 0 && firstOf(before) !== firstOf(after))
			return yield* Effect.fail(
				new Refusal({
					message:
						'The first change of a law holds the whole law. It stays the first while later ones exist.'
				})
			);
		const from = written
			.flatMap((id) => [prior.get(id), post.get(id)])
			.flatMap((row) => (row === undefined ? [] : [row.effective_from]))
			.toSorted()[0];
		if (from === undefined) continue;
		const days = [
			...new Set([from, ...after.map((row) => row.effective_from).filter((day) => day > from)])
		].toSorted();
		const entities = idsOf(
			'entity',
			(got.entity ?? []).filter((row) => row.settings_code === code).map((row) => row.id)
		);
		// the codes each entry family loses, from the first day it loses one
		const lost = new Map<LawFamily, { readonly codes: Set<string>; readonly from: string }>();
		for (const day of days) {
			const law = now(code, day);
			// ponytail: a whole fold and check per change date (a law has a handful); check only the families the
			// write touches if a save's latency shows it
			if (law !== undefined)
				yield* Effect.try({
					try: () => checkLaw(law, seen),
					catch: (cause) =>
						cause instanceof Refusal ? cause : new Refusal({ message: getErrorMessage(cause) })
				});
			const old = was(code, day);
			for (const family of LAW_ROWS) {
				if (!ENTRY_FAMILIES.some((entry) => entry === family)) continue;
				const kept = new Set((law?.rows[family] ?? []).map((row) => String(row.code)));
				for (const row of old?.rows[family] ?? [])
					if (!kept.has(String(row.code))) {
						const held = lost.get(family) ?? { codes: new Set<string>(), from: day };
						lost.set(family, { codes: held.codes.add(String(row.code)), from: held.from });
					}
			}
		}
		if (lost.size > 0 && entities.length > 0) asked.push({ entities, lost });
		const reached = written.flatMap(
			(id) =>
				reachOf(
					after.filter((row) => row.id !== id),
					prior.get(id),
					post.get(id),
					LAW_DEPTH,
					priced
				) ?? []
		);
		spans.push(...entities.flatMap((entity) => reached.map((span) => ({ entity, ...span }))));
	}
	if (asked.length > 0) {
		// ponytail: every lost code of a family is asked from the family's first lost day; ask per code if a
		// write ever takes two codes away on different days
		// one entry of each family, dated on or after the day its code went; a family that lost none asks for none
		const of = (family: (typeof ENTRY_FAMILIES)[number]) =>
			asked.map(({ entities, lost }) => ({
				entity_id: { in: [...entities] },
				catalog_code: { in: [...(lost.get(family)?.codes ?? [])] },
				since: PlainDate.unsafe(lost.get(family)?.from ?? '9999-12-31')
			}));
		const [leave = [], claim = [], adhoc = [], loan = [], cases = [], events = []] =
			ENTRY_FAMILIES.map(of);
		// one row is enough to refuse: a page, never a refusal for more rows than it holds
		const named = yield* read({
			leave_catalog_entry: {
				where: {
					or: leave.map(({ since, ...where }) => ({
						...where,
						leave_catalog_entry_day: { some: { incurred_on: { gte: since } } }
					}))
				},
				fields: ['catalog_code'],
				limit: 1
			},
			claim_catalog_entry: {
				where: {
					or: claim.map(({ since, ...where }) => ({ ...where, incurred_on: { gte: since } }))
				},
				fields: ['catalog_code'],
				limit: 1
			},
			adhoc_catalog_entry: {
				where: {
					or: adhoc.map(({ since, ...where }) => ({ ...where, incurred_on: { gte: since } }))
				},
				fields: ['catalog_code'],
				limit: 1
			},
			loan_catalog_entry: {
				where: {
					or: loan.map(({ since, ...where }) => ({
						...where,
						repayment_period: { overlaps: { from: since, to: null } }
					}))
				},
				fields: ['catalog_code'],
				limit: 1
			},
			workplace_case_catalog_entry: {
				where: {
					or: cases.map(({ since, ...where }) => ({ ...where, opened_on: { gte: since } }))
				},
				fields: ['catalog_code'],
				limit: 1
			},
			work_event: {
				where: {
					or: events.map(({ since, ...where }) => ({
						...where,
						or: [{ to: { gte: since } }, { to: { is_null: true } }]
					}))
				},
				fields: ['catalog_code'],
				limit: 1
			}
		});
		const found = Object.entries(named).flatMap(([model, page]) =>
			page.rows.slice(0, 1).map((row) => ({ model, code: row.catalog_code }))
		)[0];
		if (found !== undefined)
			return yield* Effect.fail(
				new Refusal({
					message: `${found.code}: ${found.model} rows dated on or after this change name it. Move or delete them before taking the row away.`
				})
			);
	}
	const writes: CarriedWrites = yield* amendmentsOf(read, spans);
	return writes;
});
