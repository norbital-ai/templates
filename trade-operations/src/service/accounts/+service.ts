// Pure zero-runtime-dep accounts receivable/payable aging, credit-note settlement, and account totals service.
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	maxDecimal,
	minDecimal,
	mulDecimal,
	negDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { QueryRow } from '@norbital-ai/fuselage';
import { currencyDigits } from '../quantities/+service.js';

type Direction = 'sales' | 'purchasing';
const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dec = (value: string | null | undefined): ScaledDecimal =>
	value ? parseDecimalUnsafe(value) : DECIMAL_ZERO;
const sumDecs = (values: Iterable<ScaledDecimal>): ScaledDecimal => {
	let total: ScaledDecimal = DECIMAL_ZERO;
	for (const v of values) total = addDecimal(total, v);
	return total;
};

/** The entries with something left on them at the end of a day, of everyone or of one party. */
export const accountsRead = (
	direction: Direction,
	on: PlainDate,
	party: Id<'parties'> | null = null
) =>
	({
		name: 'aging',
		where: {
			direction: { eq: direction },
			dated_on: { lte: on },
			or: [{ remaining: { ne: '0' } }, { settled_on: { gt: on } }],
			...(party ? { party: { eq: party } } : {})
		},
		limit: 10_000
	}) as const;

/** Current open receivables/payables for dashboard overdue totals without settlement history or joins. */
export const currentOverdueRead = (direction: Direction, on: PlainDate) =>
	({
		name: 'current_open',
		where: {
			direction: { eq: direction },
			kind: { in: ['invoice', 'expense', 'receipt', 'payment'] as const },
			dated_on: { lte: on },
			remaining: { ne: '0' }
		},
		limit: 10_000
	}) as const;

type Entry = QueryRow<'account_entries', 'aging'>;
type CurrentOpenEntry = QueryRow<'account_entries', 'current_open'>;

const money = (value: ScaledDecimal, currency: string) =>
	cmpDecimal(value, DECIMAL_ZERO) === 0
		? null
		: formatDecimalFixed(value, currencyDigits(currency));

export const agingBuckets = ['not_due', '1_30', '31_60', '61_90', 'over_90', 'undated'] as const;
type AgingBucket = (typeof agingBuckets)[number];
export const overdueBuckets = ['1_30', '31_60', '61_90', 'over_90'] as const;

/** How old a balance is. One with no due date is neither current nor late. */
export const agingBucket = (due: PlainDate | null, on: PlainDate): AgingBucket => {
	if (due === null) return 'undated';
	const days = PlainDate.diffDays(on, due);
	return days <= 0
		? 'not_due'
		: days <= 30
			? '1_30'
			: days <= 60
				? '31_60'
				: days <= 90
					? '61_90'
					: 'over_90';
};

/** The latest month-end balance of goods received and not yet invoiced, by currency. */
export const accrualsOn = (entries: readonly Entry[]) => {
	const groups = new Map<string, Entry[]>();
	for (const e of entries) {
		if (e.kind !== 'accrual') continue;
		const list = groups.get(e.currency);
		if (list) list.push(e);
		else groups.set(e.currency, [e]);
	}
	return [...groups].map(([currency, all]) => {
		const month = all.reduce((last, { reference }) => (reference > last ? reference : last), '');
		const held = all.filter(({ reference }) => reference === month);
		return {
			currency,
			month,
			amount: formatDecimalFixed(
				sumDecs(held.map(({ remaining }) => dec(remaining))),
				currencyDigits(currency)
			)
		};
	});
};

export type AgedEntryKind = 'invoice' | 'expense' | 'receipt' | 'payment' | 'order';
const widenEntryKind = (kind: AgedEntryKind): AgedEntryKind => kind;

const standing = (entries: readonly Entry[], on: PlainDate, includeUnaudited = false) =>
	entries.flatMap((entry) => {
		const { party, source, order, kind, currency } = entry;
		if (kind === 'accrual' || !party) return [];
		if (!includeUnaudited && entry.audited === false) return [];
		const left = sumDecs([
			dec(entry.remaining),
			...entry.settlements.filter((one) => one.on > on).map((one) => dec(one.amount))
		]);
		if (cmpDecimal(left, DECIMAL_ZERO) === 0) return [];
		const cash = kind === 'receipt' || kind === 'payment';
		const credit = !cash && cmpDecimal(left, DECIMAL_ZERO) < 0;
		return [
			{
				id: String(entry.id),
				code: entry.external_code,
				kind: widenEntryKind(kind),
				audited: entry.audited !== false,
				reference: entry.reference,
				currency,
				party: party.id,
				party_name: party.name,
				related_party: party.related_party,
				ledger: source?.id ?? '',
				ledger_name: source?.name ?? '',
				order: order?.id ?? null,
				order_number: order?.number ?? null,
				owner: order?.owner ?? null,
				staff_name: order?.owner_name ?? entry.staff_name,
				dated_on: entry.dated_on,
				due_on: cash ? null : entry.due_on,
				settlement: entry.settlement?.name ?? null,
				delivered_on: entry.delivered_on,
				reverses: entry.reverses,
				standalone: entry.standalone,
				offsets: (entry.offsets ?? []).filter((one) => one.on > on),
				balance: cash || credit ? null : money(left, currency),
				credit: credit ? money(negDecimal(left), currency) : null,
				unapplied: cash ? money(left, currency) : null
			}
		];
	});

type Standing = ReturnType<typeof standing>[number];

export const accountKey = ({
	party,
	currency
}: {
	readonly party: string;
	readonly currency: string;
}) => `${party}:${currency}`;

type Slot = { readonly row: Standing; left: ScaledDecimal };
type Invoice = Slot & { readonly taken: Map<Standing, ScaledDecimal> };
type Dated = Pick<Standing, 'code' | 'dated_on' | 'due_on'>;

const oldestDueFirst = (a: Dated, b: Dated) =>
	compareAscii(a.due_on ?? '9999', b.due_on ?? '9999') || Number(a.code) - Number(b.code);
const oldestFirst = (a: Slot, b: Slot) =>
	compareAscii(a.row.dated_on, b.row.dated_on) || Number(a.row.code) - Number(b.row.code);

function settleAccount(rows: readonly Standing[]) {
	const invoices = rows
		.flatMap((row): Invoice[] =>
			row.balance === null ? [] : [{ row, left: dec(row.balance), taken: new Map() }]
		)
		.sort((a, b) => oldestDueFirst(a.row, b.row));
	const credits = rows
		.flatMap((row): Slot[] => (row.credit === null ? [] : [{ row, left: dec(row.credit) }]))
		.sort(oldestFirst);
	const byCode = new Map(invoices.map((slot) => [slot.row.code, slot]));
	const apply = (credit: Slot, invoice: Invoice | undefined, most = credit.left) => {
		if (!invoice) return DECIMAL_ZERO;
		const part = maxDecimal(DECIMAL_ZERO, minDecimal(minDecimal(credit.left, most), invoice.left));
		credit.left = subDecimal(credit.left, part);
		invoice.left = subDecimal(invoice.left, part);
		if (cmpDecimal(part, DECIMAL_ZERO) > 0)
			invoice.taken.set(
				credit.row,
				addDecimal(invoice.taken.get(credit.row) ?? DECIMAL_ZERO, part)
			);
		return part;
	};
	const reversed = ({ row }: Slot) => byCode.get(row.reverses ?? '');
	const ofEstimate = (credit: Slot) => {
		const invoice = reversed(credit);
		return (
			credit.row.reverses !== null &&
			(!invoice ||
				(credit.row.dated_on.endsWith('-01') &&
					PlainDate.diffDays(credit.row.dated_on, invoice.row.dated_on) === 1))
		);
	};
	const replacements = (credit: Slot) =>
		ofEstimate(credit)
			? invoices.filter(({ row, left }) => {
					const days = PlainDate.diffDays(row.dated_on, credit.row.dated_on);
					return row.standalone && cmpDecimal(left, DECIMAL_ZERO) > 0 && days >= 0 && days <= 45;
				})
			: [];
	const signs: readonly ((credit: Slot) => void)[] = [
		(credit) =>
			credit.row.offsets.forEach(({ against, amount }) =>
				apply(credit, byCode.get(against), dec(amount))
			),
		(credit) => {
			if (!ofEstimate(credit)) apply(credit, reversed(credit));
		},
		(credit) => {
			const alike = replacements(credit).filter(({ left }) => cmpDecimal(left, credit.left) === 0);
			if (alike.length === 1) apply(credit, alike[0]);
		},
		(credit) => {
			const all = replacements(credit);
			if (all.length > 1 && cmpDecimal(sumDecs(all.map(({ left }) => left)), credit.left) === 0)
				for (const invoice of all) apply(credit, invoice);
		},
		(credit) => apply(credit, reversed(credit)),
		(credit) => {
			if (credit.row.order !== null)
				for (const invoice of invoices)
					if (invoice.row.order === credit.row.order) apply(credit, invoice);
		}
	];
	for (const sign of signs) for (const credit of credits) sign(credit);
	const pool = [
		...credits,
		...rows.flatMap((row): Slot[] =>
			row.unapplied === null ? [] : [{ row, left: dec(row.unapplied) }]
		)
	].sort(oldestFirst);
	let most = sumDecs(pool.map(({ left }) => left));
	const due = [...invoices];
	for (const credit of pool)
		while (
			due[0] &&
			cmpDecimal(most, DECIMAL_ZERO) > 0 &&
			cmpDecimal(credit.left, DECIMAL_ZERO) > 0
		) {
			most = subDecimal(most, apply(credit, due[0], most));
			if (cmpDecimal(due[0].left, DECIMAL_ZERO) <= 0) due.shift();
		}
	return invoices;
}

const daysLate = (due: PlainDate | null, on: PlainDate) =>
	due !== null && due < on ? PlainDate.diffDays(on, due) : null;

export const agedEntries = (
	entries: readonly Entry[],
	on: PlainDate,
	gross = false,
	options?: { readonly includeUnaudited?: boolean }
) => {
	const rows = standing(entries, on, options?.includeUnaudited === true);
	const grouped = new Map<string, Standing[]>();
	if (!gross) {
		for (const row of rows) {
			const k = accountKey(row);
			const list = grouped.get(k);
			if (list) list.push(row);
			else grouped.set(k, [row]);
		}
	}
	const settled = new Map(
		[...grouped.values()].flatMap(settleAccount).map((invoice) => [invoice.row.id, invoice])
	);
	return rows.map((row) => {
		const invoice = settled.get(row.id);
		const rest = row.balance === null ? null : (invoice?.left ?? dec(row.balance));
		const late =
			rest !== null && cmpDecimal(rest, DECIMAL_ZERO) > 0 ? daysLate(row.due_on, on) : null;
		return {
			...row,
			applied: rest === null ? null : money(subDecimal(dec(row.balance), rest), row.currency),
			left: rest === null ? null : money(rest, row.currency),
			taken: [...(invoice?.taken ?? [])].map(([{ reference }, amount]) => ({
				reference,
				amount: formatDecimalFixed(amount, currencyDigits(row.currency))
			})),
			days_overdue: late,
			bucket: row.balance === null ? ('unapplied' as const) : agingBucket(row.due_on, on)
		};
	});
};
export type AgedEntry = ReturnType<typeof agedEntries>[number];

export const openInvoices = (entries: readonly AgedEntry[], accounts: ReadonlySet<string>) =>
	entries
		.filter((row) => row.left !== null && accounts.has(accountKey(row)))
		.toSorted(oldestDueFirst);

export type AgingConcern =
	| { readonly kind: 'over_limit'; readonly amount: string; readonly currency: string }
	| { readonly kind: 'overdue'; readonly past: 30 | 60 | 90; readonly days: number };

export const lateness = (days: number | null): readonly AgingConcern[] => {
	const past = ([90, 60, 30] as const).find((limit) => days !== null && days > limit);
	return days === null || past === undefined ? [] : [{ kind: 'overdue', past, days }];
};

export const agedAccounts = (
	entries: readonly AgedEntry[],
	overLimit: ReadonlyMap<string, string> = new Map()
) => {
	const byAccount = new Map<string, AgedEntry[]>();
	for (const e of entries) {
		const k = accountKey(e);
		const list = byAccount.get(k);
		if (list) list.push(e);
		else byAccount.set(k, [e]);
	}
	return [...byAccount]
		.flatMap(([key, own]) => {
			const [first] = own;
			if (!first) return [];
			const { currency } = first;
			const sum = (of: (row: AgedEntry) => string | null) =>
				sumDecs(own.map((row) => dec(of(row))));
			const credit = sum((row) => row.credit);
			const unapplied = sum((row) => row.unapplied);
			const net = subDecimal(
				sum((row) => row.balance),
				addDecimal(credit, unapplied)
			);
			const ages = new Map(
				agingBuckets.map((bucket) => [
					bucket,
					sum((row) => (row.bucket === bucket ? row.left : null))
				])
			);
			const aged = sumDecs(ages.values());
			if (cmpDecimal(net, DECIMAL_ZERO) === 0 && cmpDecimal(aged, DECIMAL_ZERO) === 0) return [];
			const late = own.flatMap((row) => row.days_overdue ?? []);
			const oldest_overdue = late.length > 0 ? Math.max(...late) : null;
			const over = overLimit.get(key);
			const told = (value: ScaledDecimal) => money(value, currency);
			const of = (bucket: AgingBucket) => ages.get(bucket) ?? DECIMAL_ZERO;
			return [
				{
					key,
					party: first.party,
					party_name: first.party_name,
					related_party: first.related_party,
					ledger_name: first.ledger_name,
					currency,
					owed: told(maxDecimal(net, DECIMAL_ZERO)),
					in_credit: told(maxDecimal(negDecimal(net), DECIMAL_ZERO)),
					not_due: told(of('not_due')),
					'1_30': told(of('1_30')),
					'31_60': told(of('31_60')),
					'61_90': told(of('61_90')),
					over_90: told(of('over_90')),
					undated: told(of('undated')),
					overdue: told(sumDecs(overdueBuckets.map(of))),
					overdue_invoices: late.length > 0 ? late.length : null,
					unaged: told(maxDecimal(DECIMAL_ZERO, subDecimal(net, aged))),
					credit: told(credit),
					unapplied: told(unapplied),
					oldest_overdue,
					concerns: [
						...(over ? [{ kind: 'over_limit' as const, amount: over, currency }] : []),
						...lateness(oldest_overdue)
					]
				}
			];
		})
		.toSorted(
			(a, b) =>
				cmpDecimal(
					subDecimal(dec(b.owed), dec(b.in_credit)),
					subDecimal(dec(a.owed), dec(a.in_credit))
				) || compareAscii(a.party_name, b.party_name)
		);
};
export type AgedAccount = ReturnType<typeof agedAccounts>[number];

/**
 * Computes currency-grouped overdue totals from lean `current_open` rows on `on`, applying the exact same per-account
 * credit-note & unapplied-cash netting as `agedAccounts(agedEntries(...))` without requiring relation joins or JSON arrays.
 */
export const currentOverdueTotals = (entries: readonly CurrentOpenEntry[], on: PlainDate) => {
	const rows: Standing[] = entries.flatMap((entry) => {
		if (entry.kind === 'accrual' || !entry.party || entry.audited === false) return [];
		const left = dec(entry.remaining);
		if (cmpDecimal(left, DECIMAL_ZERO) === 0) return [];
		const cash = entry.kind === 'receipt' || entry.kind === 'payment';
		const credit = !cash && cmpDecimal(left, DECIMAL_ZERO) < 0;
		return [
			{
				id: String(entry.id),
				code: entry.external_code,
				kind: entry.kind,
				audited: true,
				reference: '',
				currency: entry.currency,
				party: entry.party,
				party_name: '',
				related_party: false,
				ledger: '',
				ledger_name: '',
				order: entry.order,
				order_number: null,
				owner: null,
				staff_name: null,
				dated_on: entry.dated_on,
				due_on: cash ? null : entry.due_on,
				settlement: null,
				delivered_on: null,
				reverses: entry.reverses,
				standalone: entry.standalone,
				offsets: [],
				balance: cash || credit ? null : money(left, entry.currency),
				credit: credit ? money(negDecimal(left), entry.currency) : null,
				unapplied: cash ? money(left, entry.currency) : null
			}
		];
	});
	const byAccount = new Map<string, Standing[]>();
	for (const row of rows) {
		const k = accountKey(row);
		const list = byAccount.get(k);
		if (list) list.push(row);
		else byAccount.set(k, [row]);
	}
	const accounts: { readonly currency: string; readonly overdue: string }[] = [];
	for (const own of byAccount.values()) {
		const first = own[0];
		if (!first) continue;
		const settled = settleAccount(own);
		let overdueSum: ScaledDecimal = DECIMAL_ZERO;
		for (const inv of settled) {
			if (cmpDecimal(inv.left, DECIMAL_ZERO) <= 0) continue;
			if (daysLate(inv.row.due_on, on) !== null) {
				overdueSum = addDecimal(overdueSum, inv.left);
			}
		}
		const overdue = money(overdueSum, first.currency);
		if (overdue !== null) accounts.push({ currency: first.currency, overdue });
	}
	return accountTotals(accounts, ['overdue']);
};

export const accountTotals = <const F extends string>(
	accounts: readonly ({ readonly currency: string } & Readonly<Record<F, string | null>>)[],
	fields: readonly F[]
) => {
	const byCurrency = new Map<string, (typeof accounts)[number][]>();
	for (const a of accounts) {
		const list = byCurrency.get(a.currency);
		if (list) list.push(a);
		else byCurrency.set(a.currency, [a]);
	}
	return [...byCurrency].map(([currency, rows]) => ({
		currency,
		accounts: rows.length,
		figures: fields.map((field) => ({
			field,
			value: formatDecimalFixed(
				sumDecs(rows.map((row) => dec(row[field]))),
				currencyDigits(currency)
			)
		}))
	}));
};

// ── Customer credit standing & overdue positions (former `src/lib/reports/credit.ts`) ──

/** Every customer's Kingdee credit position. */
export const creditRead = {
	name: 'standing',
	limit: 10_000
} as const;

type CreditSnapshot = QueryRow<'credit_snapshots', 'standing'>;

const standingOf = ({
	party,
	currency,
	credit_hold,
	credit_limit,
	credit_used
}: CreditSnapshot) => {
	if (!party) return [];
	const over =
		credit_limit === null || credit_used === null
			? null
			: subDecimal(dec(credit_used), dec(credit_limit));
	const digits = currencyDigits(currency);
	return [
		{
			key: accountKey({ party: party.id, currency }),
			party_name: party.name,
			related_party: party.related_party,
			currency,
			held: credit_hold,
			credit_limit,
			credit_used,
			credit_available: over === null ? null : formatDecimalFixed(negDecimal(over), digits),
			over_limit:
				over !== null && cmpDecimal(over, DECIMAL_ZERO) > 0
					? formatDecimalFixed(over, digits)
					: null
		}
	];
};

/** By how much each account is over its limit, of those that are. */
export const overLimits = (snapshots: readonly CreditSnapshot[]) =>
	new Map(
		snapshots
			.flatMap(standingOf)
			.flatMap(({ key, over_limit }) => (over_limit === null ? [] : [[key, over_limit] as const]))
	);

/** Every customer who owes something or has used some of their credit: the held first, then the most overdue. */
export function creditPositions(
	snapshots: readonly CreditSnapshot[],
	accounts: readonly AgedAccount[]
) {
	const limits = new Map(snapshots.flatMap(standingOf).map((row) => [row.key, row]));
	const owing = new Map(accounts.map((row) => [row.key, row]));
	return [...new Set([...limits.keys(), ...owing.keys()])]
		.flatMap((key) => {
			const limit = limits.get(key);
			const account = owing.get(key);
			const known = limit ?? account;
			if (!known) return [];
			const reasons = [
				...(limit?.held ? (['held'] as const) : []),
				...(limit?.over_limit != null ? (['over_limit'] as const) : []),
				...(account?.overdue != null ? (['overdue'] as const) : [])
			];
			return [
				{
					key,
					party_name: known.party_name,
					related_party: known.related_party,
					currency: known.currency,
					held: limit?.held ?? false,
					credit_limit: limit?.credit_limit ?? null,
					credit_used: limit?.credit_used ?? null,
					credit_available: limit?.credit_available ?? null,
					over_limit: limit?.over_limit ?? null,
					owed: account?.owed ?? null,
					not_due: account?.not_due ?? null,
					overdue: account?.overdue ?? null,
					'1_30': account?.['1_30'] ?? null,
					'31_60': account?.['31_60'] ?? null,
					'61_90': account?.['61_90'] ?? null,
					over_90: account?.over_90 ?? null,
					overdue_invoices: account?.overdue_invoices ?? null,
					reasons
				}
			];
		})
		.filter(
			({ reasons, owed, credit_used }) =>
				reasons.length > 0 || owed !== null || cmpDecimal(dec(credit_used), DECIMAL_ZERO) > 0
		)
		.toSorted(
			(a, b) =>
				Number(b.held) - Number(a.held) ||
				cmpDecimal(dec(b.overdue), dec(a.overdue)) ||
				cmpDecimal(dec(b.owed ?? b.credit_used), dec(a.owed ?? a.credit_used)) ||
				compareAscii(a.party_name, b.party_name)
		);
}

// ── Opt-in unaudited / unlinked order projection merged into AR / AP Aging (zero double-counting) ──

export type SettlementTermRule = {
	readonly creditDays: number;
	readonly fromMonthEnd: boolean;
};

/** Parses Kingdee ledger `settlementRules` JSON (`{ code: { creditDays, fromMonthEnd } }`) safely without runtime deps. */
export function parseSettlementRules(raw: unknown): Readonly<Record<string, SettlementTermRule>> {
	if (typeof raw !== 'string' || raw.trim() === '') return {};
	try {
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
		const out: Record<string, SettlementTermRule> = {};
		for (const [code, val] of Object.entries(parsed)) {
			if (typeof val !== 'object' || val === null) continue;
			const creditDays = Reflect.get(val, 'creditDays');
			const fromMonthEnd = Reflect.get(val, 'fromMonthEnd');
			if (
				typeof creditDays === 'number' &&
				Number.isInteger(creditDays) &&
				creditDays >= 0 &&
				creditDays <= 3650 &&
				typeof fromMonthEnd === 'boolean'
			) {
				out[code] = { creditDays, fromMonthEnd };
			}
		}
		return out;
	} catch {
		return {};
	}
}

/** Computes `estimated_delivery_date + payment_terms.credit_days` (or month-end + `credit_days`); `null` when either is missing. */
export function dueDateForTerm(
	baseDate: PlainDate | null,
	rule: SettlementTermRule | undefined
): PlainDate | null {
	if (baseDate === null || rule === undefined) return null;
	if (!rule.fromMonthEnd) return PlainDate.addDays(baseDate, rule.creditDays);
	const year = Number(baseDate.slice(0, 4));
	const month = Number(baseDate.slice(5, 7));
	const nextYear = month === 12 ? year + 1 : year;
	const nextMonth = month === 12 ? 1 : month + 1;
	const firstOfNext = PlainDate.unsafe(
		`${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-01`
	);
	const monthEnd = PlainDate.addDays(firstOfNext, -1);
	return PlainDate.addDays(monthEnd, rule.creditDays);
}

/** Active unaudited / unlinked order lines for opt-in AR/AP aging projection. */
export const unbilledOrdersRead = (direction: Direction) =>
	({
		name: 'unbilled_orders',
		where: {
			order: {
				is: {
					direction: { eq: direction },
					active: { eq: true },
					archived: { eq: false },
					voided: { eq: false },
					or: [{ linked: { eq: false } }, { unaudited: { eq: true } }]
				}
			}
		},
		limit: 10_000
	}) as const;

/** Non-void invoices of one direction used to subtract already-invoiced line quantities with zero double-counting. */
export const unbilledInvoicesRead = (direction: Direction) =>
	({
		name: 'invoice_list',
		where: {
			kind: { eq: 'invoice' as const },
			status: { ne: 'void' as const },
			order: { is: { direction: { eq: direction } } }
		},
		limit: 10_000
	}) as const;

export type UnbilledOrderLineInput = {
	readonly id: Id<'order_lines'>;
	readonly quantity: string;
	readonly total: string;
	readonly currency: Uppercase<string>;
	readonly line_closed?: boolean | null | undefined;
	readonly group?: { readonly estimated_delivery_date: PlainDate } | null | undefined;
	readonly order: {
		readonly id: Id<'orders'>;
		readonly number: string;
		readonly direction: Direction;
		readonly ordered_on: PlainDate;
		readonly estimated_delivery_date?: PlainDate | null | undefined;
		readonly linked: boolean;
		readonly unaudited: boolean;
		readonly active: boolean;
		readonly archived: boolean;
		readonly voided: boolean;
		readonly owner?: Id<'sys_user'> | null | undefined;
		readonly owner_name?: string | null | undefined;
		readonly party: {
			readonly id: Id<'parties'>;
			readonly name: string;
			readonly related_party: boolean;
		} | null;
		readonly ledger?:
			{ readonly id: Id<'sys_integration'>; readonly name: string } | null | undefined;
		readonly payment_terms?:
			| {
					readonly name: string;
					readonly external_code?: string | null | undefined;
			  }
			| null
			| undefined;
	} | null;
};

export type UnbilledOrderInvoiceInput = {
	readonly status: 'draft' | 'issued' | 'void';
	readonly items?:
		| readonly {
				readonly order_line_id: string;
				readonly quantity: string;
		  }[]
		| null
		| undefined;
};

/**
 * Projects unbilled balances of unaudited / unlinked Sales Orders (AR) or Purchase Orders (AP) as `AgedEntry` rows:
 * - Unbilled line balance = `max(0, ordered - invoiced) / ordered * line_total` (zero double-counting with posted or unaudited invoices).
 * - Due date = `estimated_delivery_date + payment_terms.credit_days` (else `null` -> `undated`).
 */
export function buildUnbilledOrderEntries(args: {
	readonly direction: Direction;
	readonly lines: readonly UnbilledOrderLineInput[];
	readonly invoices: readonly UnbilledOrderInvoiceInput[];
	readonly settlementRulesByLedger: ReadonlyMap<
		string,
		Readonly<Record<string, SettlementTermRule>>
	>;
	readonly on: PlainDate;
	readonly includeUnauditedInvoices: boolean;
}): readonly AgedEntry[] {
	const invoicedByLine = new Map<string, ScaledDecimal>();
	for (const inv of args.invoices) {
		if (inv.status === 'void') continue;
		if (inv.status === 'draft' && !args.includeUnauditedInvoices) continue;
		for (const item of inv.items ?? []) {
			const prev = invoicedByLine.get(item.order_line_id) ?? DECIMAL_ZERO;
			invoicedByLine.set(item.order_line_id, addDecimal(prev, dec(item.quantity)));
		}
	}

	type BucketedOrder = {
		readonly order: NonNullable<UnbilledOrderLineInput['order']>;
		readonly party: NonNullable<NonNullable<UnbilledOrderLineInput['order']>['party']>;
		readonly currency: Uppercase<string>;
		readonly dueOn: PlainDate | null;
		amount: ScaledDecimal;
	};
	const grouped = new Map<string, BucketedOrder>();

	for (const line of args.lines) {
		const order = line.order;
		if (!order || !order.party) continue;
		if (order.direction !== args.direction) continue;
		if (!order.active || order.archived || order.voided) continue;
		if (order.linked && !order.unaudited) continue;
		if (order.ordered_on > args.on) continue;
		if (line.line_closed === true) continue;

		const ordered = dec(line.quantity);
		if (cmpDecimal(ordered, DECIMAL_ZERO) <= 0) continue;
		const invoiced = maxDecimal(DECIMAL_ZERO, invoicedByLine.get(line.id) ?? DECIMAL_ZERO);
		const unbilled = maxDecimal(DECIMAL_ZERO, subDecimal(ordered, invoiced));
		if (cmpDecimal(unbilled, DECIMAL_ZERO) <= 0) continue;

		const digits = currencyDigits(line.currency);
		const lineTotal = dec(line.total);
		if (cmpDecimal(lineTotal, DECIMAL_ZERO) <= 0) continue;
		const share = divDecimal(mulDecimal(lineTotal, unbilled), ordered, digits, 'half-from-zero');
		if (share === undefined || cmpDecimal(share, DECIMAL_ZERO) <= 0) continue;

		const baseDate = line.group?.estimated_delivery_date ?? order.estimated_delivery_date ?? null;
		const ledgerRules = order.ledger
			? args.settlementRulesByLedger.get(order.ledger.id)
			: undefined;
		const termCode = order.payment_terms?.external_code?.trim() ?? '';
		const rule = termCode && ledgerRules ? ledgerRules[termCode] : undefined;
		const dueOn = dueDateForTerm(baseDate, rule);

		const groupKey = `${order.id}:${line.currency}:${dueOn ?? 'undated'}`;
		const existing = grouped.get(groupKey);
		if (existing) {
			existing.amount = addDecimal(existing.amount, share);
		} else {
			grouped.set(groupKey, {
				order,
				party: order.party,
				currency: line.currency,
				dueOn,
				amount: share
			});
		}
	}

	const entries: AgedEntry[] = [];
	for (const [key, item] of grouped) {
		const balance = money(item.amount, item.currency);
		if (balance === null) continue;
		const late = daysLate(item.dueOn, args.on);
		entries.push({
			id: `order:${key}`,
			code: `order:${key}`,
			kind: 'order',
			audited: false,
			reference: item.order.number,
			currency: item.currency,
			party: item.party.id,
			party_name: item.party.name,
			related_party: item.party.related_party,
			ledger: item.order.ledger?.id ?? '',
			ledger_name: item.order.ledger?.name ?? '',
			order: item.order.id,
			order_number: item.order.number,
			owner: item.order.owner ?? null,
			staff_name: item.order.owner_name ?? null,
			dated_on: item.order.ordered_on,
			due_on: item.dueOn,
			settlement: item.order.payment_terms?.name ?? null,
			delivered_on: null,
			reverses: null,
			standalone: false,
			offsets: [],
			balance,
			credit: null,
			unapplied: null,
			applied: null,
			left: balance,
			taken: [],
			days_overdue: late,
			bucket: agingBucket(item.dueOn, args.on)
		});
	}
	return entries.toSorted(
		(a, b) =>
			compareAscii(a.due_on ?? '9999', b.due_on ?? '9999') || compareAscii(a.reference, b.reference)
	);
}

/** Merges posted/unaudited Kingdee account entries with optional projected unbilled order entries. */
export const mergeAgingEntries = (
	posted: readonly AgedEntry[],
	orderEntries: readonly AgedEntry[]
): readonly AgedEntry[] => [...posted, ...orderEntries];
