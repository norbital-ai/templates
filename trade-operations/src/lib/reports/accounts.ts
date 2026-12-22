// What customers owe and suppliers are owed on a day: every entry of their accounts as it stood at its end, how long
// past due it was, and what the receipts and credit notes no invoice names yet leave of it.
import { BigDecimal } from 'effect';
import { PlainDate, type Id, type ReadAnswer } from '@norbital-ai/fuselage';
import { currencyDigits, fixedDecimal } from '../purchase-listing.js';
import { decimal } from './trade-line.js';

type Direction = 'sales' | 'purchasing';
/** The entries with something left on them at the end of a day, of everyone or of one party. */
export const accountsRead = (
	direction: Direction,
	on: PlainDate,
	party: Id<'parties'> | null = null
) =>
	({
		account_entries: {
			where: {
				direction: { eq: direction },
				dated_on: { lte: on },
				or: [{ remaining: { ne: '0' } }, { settled_on: { gt: on } }],
				...(party ? { party: { eq: party } } : {})
			},
			fields: [
				'external_code',
				'kind',
				'reference',
				'dated_on',
				'due_on',
				'delivered_on',
				'staff_name',
				'currency',
				'remaining',
				'settlements',
				'reverses',
				'offsets',
				'standalone'
			],
			source: { fields: ['name'] },
			settlement: { fields: ['name'] },
			party: { fields: ['name', 'related_party'] },
			order: { fields: ['number', 'owner', 'owner_name'] },
			limit: 10_000
		}
	}) as const;
type Entry = ReadAnswer<ReturnType<typeof accountsRead>>['account_entries']['rows'][number];

const zero = BigDecimal.fromBigInt(0n);
/** An amount as its currency writes it; nothing at all is `null`. */
const money = (value: BigDecimal.BigDecimal, currency: string) =>
	BigDecimal.isZero(value) ? null : fixedDecimal(value, currencyDigits(currency));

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
export const accrualsOn = (entries: readonly Entry[]) =>
	[
		...Map.groupBy(
			entries.filter(({ kind }) => kind === 'accrual'),
			({ currency }) => currency
		)
	].map(([currency, all]) => {
		const month = all.reduce((last, { reference }) => (reference > last ? reference : last), '');
		const held = all.filter(({ reference }) => reference === month);
		return {
			currency,
			month,
			amount: fixedDecimal(
				BigDecimal.sumAll(held.map(({ remaining }) => decimal(remaining))),
				currencyDigits(currency)
			)
		};
	});

/**
 * Each entry as it stood at the end of a day: what was settled after it was still left on it. An invoice is a balance, a
 * credit note a credit, and a receipt or payment is unapplied as far as no invoice names it.
 */
const standing = (entries: readonly Entry[], on: PlainDate) =>
	entries.flatMap((entry) => {
		const { party, source, order, kind, currency } = entry;
		if (kind === 'accrual' || !party) return [];
		const left = BigDecimal.sumAll([
			decimal(entry.remaining),
			...entry.settlements.filter((one) => one.on > on).map((one) => decimal(one.amount))
		]);
		if (BigDecimal.isZero(left)) return [];
		const cash = kind === 'receipt' || kind === 'payment';
		const credit = !cash && BigDecimal.isNegative(left);
		return [
			{
				id: entry.id,
				code: entry.external_code,
				kind,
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
				// the order says who sold or bought it; without one, the name Kingdee has on the entry
				staff_name: order?.owner_name ?? entry.staff_name,
				dated_on: entry.dated_on,
				due_on: cash ? null : entry.due_on,
				settlement: entry.settlement?.name ?? null,
				delivered_on: entry.delivered_on,
				reverses: entry.reverses,
				standalone: entry.standalone,
				offsets: (entry.offsets ?? []).filter((one) => one.on > on),
				balance: cash || credit ? null : money(left, currency),
				credit: credit ? money(BigDecimal.negate(left), currency) : null,
				unapplied: cash ? money(left, currency) : null
			}
		];
	});
type Standing = ReturnType<typeof standing>[number];
/** One party's account in one currency. */
export const accountKey = ({
	party,
	currency
}: {
	readonly party: string;
	readonly currency: string;
}) => `${party}:${currency}`;

type Slot = { readonly row: Standing; left: BigDecimal.BigDecimal };
/** An invoice, and how much each credit note or receipt took off it. */
type Invoice = Slot & { readonly taken: Map<Standing, BigDecimal.BigDecimal> };
type Dated = Pick<Standing, 'code' | 'dated_on' | 'due_on'>;
const oldestDueFirst = (a: Dated, b: Dated) =>
	(a.due_on ?? '9999').localeCompare(b.due_on ?? '9999') || Number(a.code) - Number(b.code);
const oldestFirst = (a: Slot, b: Slot) =>
	a.row.dated_on.localeCompare(b.row.dated_on) || Number(a.row.code) - Number(b.row.code);
/**
 * What is left of each invoice of one account once its credits are taken off it, and what took it off. A credit note goes
 * to the invoice it belongs to, the surest sign first; whatever is left over, with the receipts no invoice names, pays the
 * oldest due. What the party owes in all is the same either way.
 */
function settleAccount(rows: readonly Standing[]) {
	const invoices = rows
		.flatMap((row): Invoice[] =>
			row.balance === null ? [] : [{ row, left: decimal(row.balance), taken: new Map() }]
		)
		.sort((a, b) => oldestDueFirst(a.row, b.row));
	const credits = rows
		.flatMap((row): Slot[] => (row.credit === null ? [] : [{ row, left: decimal(row.credit) }]))
		.sort(oldestFirst);
	const byCode = new Map(invoices.map((slot) => [slot.row.code, slot]));
	const apply = (credit: Slot, invoice: Invoice | undefined, most = credit.left) => {
		if (!invoice) return zero;
		const part = BigDecimal.max(
			zero,
			BigDecimal.min(BigDecimal.min(credit.left, most), invoice.left)
		);
		credit.left = BigDecimal.subtract(credit.left, part);
		invoice.left = BigDecimal.subtract(invoice.left, part);
		if (BigDecimal.isPositive(part))
			invoice.taken.set(credit.row, BigDecimal.sum(invoice.taken.get(credit.row) ?? zero, part));
		return part;
	};
	const reversed = ({ row }: Slot) => byCode.get(row.reverses ?? '');
	/** Month end bills a delivery provisionally and the first of the next month reverses that bill. */
	const ofEstimate = (credit: Slot) => {
		const invoice = reversed(credit);
		return (
			credit.row.reverses !== null &&
			(!invoice ||
				(credit.row.dated_on.endsWith('-01') &&
					PlainDate.diffDays(credit.row.dated_on, invoice.row.dated_on) === 1))
		);
	};
	/** The VAT invoices entered by hand in the 45 days after, one of which takes the estimate's place. */
	const replacements = (credit: Slot) =>
		ofEstimate(credit)
			? invoices.filter(({ row, left }) => {
					const days = PlainDate.diffDays(row.dated_on, credit.row.dated_on);
					return row.standalone && BigDecimal.isPositive(left) && days >= 0 && days <= 45;
				})
			: [];
	const signs: readonly ((credit: Slot) => void)[] = [
		// Kingdee itself set it off against these later
		(credit) =>
			credit.row.offsets.forEach(({ against, amount }) =>
				apply(credit, byCode.get(against), decimal(amount))
			),
		(credit) => {
			if (!ofEstimate(credit)) apply(credit, reversed(credit));
		},
		(credit) => {
			const alike = replacements(credit).filter(({ left }) => BigDecimal.equals(left, credit.left));
			if (alike.length === 1) apply(credit, alike[0]);
		},
		(credit) => {
			const all = replacements(credit);
			if (
				all.length > 1 &&
				BigDecimal.equals(BigDecimal.sumAll(all.map(({ left }) => left)), credit.left)
			)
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
			row.unapplied === null ? [] : [{ row, left: decimal(row.unapplied) }]
		)
	].sort(oldestFirst);
	// a refund is less than nothing: it takes its amount back from the latest of them
	let most = BigDecimal.sumAll(pool.map(({ left }) => left));
	const due = [...invoices];
	for (const credit of pool)
		while (due[0] && BigDecimal.isPositive(most) && BigDecimal.isPositive(credit.left)) {
			most = BigDecimal.subtract(most, apply(credit, due[0], most));
			if (!BigDecimal.isPositive(due[0].left)) due.shift();
		}
	return invoices;
}

/** Whole days past due; `null` when it is not, or has no due date. */
const daysLate = (due: PlainDate | null, on: PlainDate) =>
	due !== null && due < on ? PlainDate.diffDays(on, due) : null;
/**
 * Every entry of every account on a day, with what is left of it and how late that is. `left` is after the credits and
 * receipts are taken off, or where `gross`, the invoice's own balance.
 */
export const agedEntries = (entries: readonly Entry[], on: PlainDate, gross = false) => {
	const rows = standing(entries, on);
	const settled = new Map(
		(gross ? [] : [...Map.groupBy(rows, accountKey).values()])
			.flatMap(settleAccount)
			.map((invoice) => [invoice.row.id, invoice])
	);
	return rows.map((row) => {
		const invoice = settled.get(row.id);
		const rest = row.balance === null ? null : (invoice?.left ?? decimal(row.balance));
		const late = rest !== null && BigDecimal.isPositive(rest) ? daysLate(row.due_on, on) : null;
		return {
			...row,
			applied:
				rest === null ? null : money(BigDecimal.subtract(decimal(row.balance), rest), row.currency),
			left: rest === null ? null : money(rest, row.currency),
			/** The credit notes and receipts taken off it, and how much of each. */
			taken: [...(invoice?.taken ?? [])].map(([{ reference }, amount]) => ({
				reference,
				amount: fixedDecimal(amount, currencyDigits(row.currency))
			})),
			days_overdue: late,
			bucket: row.balance === null ? ('unapplied' as const) : agingBucket(row.due_on, on)
		};
	});
};
export type AgedEntry = ReturnType<typeof agedEntries>[number];
/** The invoices of one account with something left, the oldest due first: what is overdue of it leads. */
export const openInvoices = (entries: readonly AgedEntry[], accounts: ReadonlySet<string>) =>
	entries
		.filter((row) => row.left !== null && accounts.has(accountKey(row)))
		.toSorted(oldestDueFirst);

/** What looks off about a balance: above its party's credit limit, or overdue past 30, 60 or 90 days. */
export type AgingConcern =
	| { readonly kind: 'over_limit'; readonly amount: string; readonly currency: string }
	| { readonly kind: 'overdue'; readonly past: 30 | 60 | 90; readonly days: number };
/** Nothing is said of the first 30 days. */
export const lateness = (days: number | null): readonly AgingConcern[] => {
	const past = ([90, 60, 30] as const).find((limit) => days !== null && days > limit);
	return days === null || past === undefined ? [] : [{ kind: 'overdue', past, days }];
};

/**
 * Each account, the most owed first: what it comes to, by age, and what looks off. An account that comes to nothing is
 * left out. What no invoice is left to carry is `unaged`. `overLimit` is by account.
 */
export const agedAccounts = (
	entries: readonly AgedEntry[],
	overLimit: ReadonlyMap<string, string> = new Map()
) =>
	[...Map.groupBy(entries, accountKey)]
		.flatMap(([key, own]) => {
			const [first] = own;
			if (!first) return [];
			const { currency } = first;
			const sum = (of: (row: AgedEntry) => string | null) =>
				BigDecimal.sumAll(own.map((row) => decimal(of(row))));
			const credit = sum((row) => row.credit);
			const unapplied = sum((row) => row.unapplied);
			const net = BigDecimal.subtract(
				sum((row) => row.balance),
				BigDecimal.sum(credit, unapplied)
			);
			const ages = new Map(
				agingBuckets.map((bucket) => [
					bucket,
					sum((row) => (row.bucket === bucket ? row.left : null))
				])
			);
			const aged = BigDecimal.sumAll(ages.values());
			if (BigDecimal.isZero(net) && BigDecimal.isZero(aged)) return [];
			const late = own.flatMap((row) => row.days_overdue ?? []);
			const oldest_overdue = late.length > 0 ? Math.max(...late) : null;
			const over = overLimit.get(key);
			const told = (value: BigDecimal.BigDecimal) => money(value, currency);
			const of = (bucket: AgingBucket) => ages.get(bucket) ?? zero;
			return [
				{
					key,
					party: first.party,
					party_name: first.party_name,
					related_party: first.related_party,
					ledger_name: first.ledger_name,
					currency,
					owed: told(BigDecimal.max(net, zero)),
					in_credit: told(BigDecimal.max(BigDecimal.negate(net), zero)),
					not_due: told(of('not_due')),
					'1_30': told(of('1_30')),
					'31_60': told(of('31_60')),
					'61_90': told(of('61_90')),
					over_90: told(of('over_90')),
					undated: told(of('undated')),
					overdue: told(BigDecimal.sumAll(overdueBuckets.map(of))),
					overdue_invoices: late.length > 0 ? late.length : null,
					unaged: told(BigDecimal.max(zero, BigDecimal.subtract(net, aged))),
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
				BigDecimal.Order(
					BigDecimal.subtract(decimal(b.owed), decimal(b.in_credit)),
					BigDecimal.subtract(decimal(a.owed), decimal(a.in_credit))
				) || a.party_name.localeCompare(b.party_name)
		);
export type AgedAccount = ReturnType<typeof agedAccounts>[number];

/** What some accounts add up to and how many they are, a line a currency. */
export const accountTotals = <const F extends string>(
	accounts: readonly ({ readonly currency: string } & Readonly<Record<F, string | null>>)[],
	fields: readonly F[]
) =>
	[...Map.groupBy(accounts, ({ currency }) => currency)].map(([currency, rows]) => ({
		currency,
		accounts: rows.length,
		figures: fields.map((field) => ({
			field,
			value: fixedDecimal(
				BigDecimal.sumAll(rows.map((row) => decimal(row[field]))),
				currencyDigits(currency)
			)
		}))
	}));
