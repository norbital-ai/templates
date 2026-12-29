// Direct-import formal verification of `./+service.ts` credit standing (`overLimits`, `creditPositions`).
import type { Id } from '@norbital-ai/fuselage/pure';
import { creditPositions, overLimits, type AgedAccount } from './+service.ts';

type UsedLevel = '0.00' | '80.00' | '150.00';

let usedLevel: UsedLevel = '150.00';
let held = false;
let hasOverdue = false;

export function setCreditStandingCase(u: UsedLevel, isHeld: boolean, overdue: boolean) {
	usedLevel = u;
	held = isHeld;
	hasOverdue = overdue;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** `overLimits` reports strictly positive excess above limit and `creditPositions` prioritizes held accounts and attaches exact reasons. */
export function creditStandingAndOrderingSound() {
	const p1 = testId<'parties'>('p1');
	const p2 = testId<'parties'>('p2');

	const snapshots = [
		{
			id: testId<'credit_snapshots'>('cs1'),
			revision: 1,
			currency: 'CNY' as const,
			credit_hold: held,
			credit_limit: '100.00',
			credit_used: usedLevel,
			party: { id: p1, revision: 1, name: 'Alpha', related_party: false }
		},
		{
			id: testId<'credit_snapshots'>('cs2'),
			revision: 1,
			currency: 'CNY' as const,
			credit_hold: true,
			credit_limit: '200.00',
			credit_used: '50.00',
			party: { id: p2, revision: 1, name: 'Beta', related_party: false }
		}
	];
	const overs = overLimits(snapshots);
	const expectedOver = usedLevel === '150.00' ? '50.00' : undefined;
	if (overs.get(`${p1}:CNY`) !== expectedOver) return false;
	if (overs.has(`${p2}:CNY`)) return false;

	const accounts: readonly AgedAccount[] = hasOverdue
		? [
				{
					key: `${p1}:CNY`,
					party: p1,
					party_name: 'Alpha',
					related_party: false,
					ledger_name: 'KD',
					currency: 'CNY',
					owed: '60.00',
					in_credit: null,
					not_due: '20.00',
					'1_30': '40.00',
					'31_60': null,
					'61_90': null,
					over_90: null,
					undated: null,
					overdue: '40.00',
					overdue_invoices: 1,
					unaged: null,
					credit: null,
					unapplied: null,
					oldest_overdue: 15,
					concerns: []
				}
			]
		: [];

	const positions = creditPositions(snapshots, accounts);
	const alpha = positions.find((row) => row.key === `${p1}:CNY`);
	const beta = positions.find((row) => row.key === `${p2}:CNY`);
	if (!beta || !beta.reasons.includes('held')) return false;
	if (!held && usedLevel === '0.00' && !hasOverdue) {
		return alpha === undefined;
	}
	if (!alpha) return false;
	if (alpha.reasons.includes('over_limit') !== (usedLevel === '150.00')) return false;
	if (alpha.reasons.includes('overdue') !== hasOverdue) return false;
	if (!held && positions[0]?.key !== `${p2}:CNY`) return false;
	return true;
}
