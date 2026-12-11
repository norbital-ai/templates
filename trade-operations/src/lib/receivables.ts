import { PlainDate, type Instant } from '@norbital-ai/fuselage';
import { BigDecimal, DateTime } from 'effect';

export const earliestReceivablesCutoff = '2024-12-31';

export const receivableEntries = {
	kind: 'json',
	shape: {
		kind: 'object',
		fields: {
			contact_id: { kind: 'text' },
			customer_id: { kind: 'text' },
			customer: { kind: 'text' },
			reference: { kind: 'text' },
			kind: { kind: 'enum', values: ['invoice', 'receipt'] },
			business_on: { kind: 'date' },
			due_on: { kind: 'date', optional: true },
			// Kingdee's own due date: what its checkpoint sums, beside the one the order's terms set
			kingdee_due_on: { kind: 'date', optional: true },
			settlement: { kind: 'text', optional: true },
			delivered_on: { kind: 'date', optional: true },
			order_number: { kind: 'text', optional: true },
			remaining: { kind: 'text' },
			settlements: {
				kind: 'object',
				fields: { on: { kind: 'date' }, amount: { kind: 'text' } },
				many: true
			}
		}
	},
	many: true
} as const;

/**
 * First day of 2 calendar months before `observed_at`: covers today, last month-end, and the prior
 * month so `recent_entries` stays ~15–20× smaller than full history while keeping rollback exact
 * for every cutoff `as_of >= recent_since`.
 */
export function recentMirrorCutoff(observed_at: Instant): PlainDate {
	const day = DateTime.makeUnsafe(observed_at.slice(0, 10));
	const start = DateTime.subtract(DateTime.startOf(day, 'month'), { months: 2 });
	return PlainDate.unsafe(DateTime.formatIsoDateUtc(start));
}

export function projectRecentEntries<
	E extends {
		readonly remaining: string;
		readonly settlements: readonly { readonly on: PlainDate; readonly amount: string }[];
	}
>(entries: readonly E[], cutoff: PlainDate): E[] {
	const out: E[] = [];
	for (const entry of entries) {
		const open = !BigDecimal.isZero(BigDecimal.fromStringUnsafe(entry.remaining));
		const recentSettlements = entry.settlements.filter((settlement) => settlement.on > cutoff);
		if (!open && recentSettlements.length === 0) continue;
		out.push({ ...entry, settlements: recentSettlements });
	}
	return out;
}
