// How each customer stands against its credit limit.
import { BigDecimal } from 'effect';
import type { ReadAnswer } from '@norbital-ai/fuselage';
import { currencyDigits, fixedDecimal } from '../purchase-listing.js';
import { type AgedAccount, accountKey } from './accounts.js';
import { decimal } from './trade-line.js';

/** Every customer's Kingdee credit position. */
export const creditRead = {
	credit_snapshots: {
		fields: ['currency', 'credit_limit', 'credit_used', 'credit_hold'],
		party: { fields: ['name', 'related_party'] },
		limit: 10_000
	}
} as const;
type Snapshot = ReadAnswer<typeof creditRead>['credit_snapshots']['rows'][number];

const standingOf = ({ party, currency, credit_hold, credit_limit, credit_used }: Snapshot) => {
	if (!party) return [];
	const over =
		credit_limit === null || credit_used === null
			? null
			: BigDecimal.subtract(decimal(credit_used), decimal(credit_limit));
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
			credit_available: over && fixedDecimal(BigDecimal.negate(over), digits),
			over_limit: over && BigDecimal.isPositive(over) ? fixedDecimal(over, digits) : null
		}
	];
};
/** By how much each account is over its limit, of those that are. */
export const overLimits = (snapshots: readonly Snapshot[]) =>
	new Map(
		snapshots
			.flatMap(standingOf)
			.flatMap(({ key, over_limit }) => (over_limit === null ? [] : [[key, over_limit] as const]))
	);

/** Every customer who owes something or has used some of their credit: the held first, then the most overdue. */
export function creditPositions(snapshots: readonly Snapshot[], accounts: readonly AgedAccount[]) {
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
				reasons.length > 0 || owed !== null || BigDecimal.isPositive(decimal(credit_used))
		)
		.toSorted(
			(a, b) =>
				Number(b.held) - Number(a.held) ||
				BigDecimal.Order(decimal(b.overdue), decimal(a.overdue)) ||
				BigDecimal.Order(decimal(b.owed ?? b.credit_used), decimal(a.owed ?? a.credit_used)) ||
				a.party_name.localeCompare(b.party_name)
		);
}
