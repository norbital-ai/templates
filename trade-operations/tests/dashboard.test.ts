import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { fixtureId } from './test-runtime.js';
import { agingSummary, overdueTotals, type AgingOpenItem } from '../src/lib/reports.js';

test('overdue receivables total per currency, never across currencies', () => {
	const ledger = fixtureId('sys_integration', 'kingdee');
	const entry = (fields: Partial<AgingOpenItem>): AgingOpenItem => ({
		kind: 'open_item',
		contact_id: null,
		order: null,
		order_number: '',
		invoice: null,
		ledger,
		ledger_name: 'Primary',
		party: 'a',
		party_name: 'Customer A',
		reference: 'INV',
		currency: 'CNY',
		issued_on: PlainDate.make('2026-09-01'),
		due_on: PlainDate.make('2026-10-01'),
		settlement: null,
		delivered_on: null,
		as_of: PlainDate.make('2026-11-20'),
		bucket: '31_60',
		balance: '10',
		unapplied: '0',
		overpaid: '0',
		credit: '0',
		...fields
	});
	expect(
		overdueTotals(
			agingSummary([
				entry({}),
				entry({ bucket: 'over_90', balance: '5' }),
				entry({
					party: 'b',
					bucket: 'not_due',
					due_on: PlainDate.make('2026-12-01'),
					balance: '7'
				}),
				entry({ party: 'c', currency: 'USD', bucket: '1_30', balance: '3' })
			])
		)
	).toEqual([
		{ currency: 'CNY', customers: 1, overdue: '15' },
		{ currency: 'USD', customers: 1, overdue: '3' }
	]);
});
