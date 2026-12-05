import { expect, it as test } from '@effect/vitest';
import { marginSeries } from '../src/lib/reports.js';
test('real margins include reversals, keep currencies separate, never total missing costs as zero, and skip unowned rows', () => {
	const base = {
		owner: 'sales-1',
		owner_name: 'Salesperson',
		currency: 'SGD',
		margin: '8'
	};
	expect(
		marginSeries([
			base,
			{ ...base, margin: '-2' },
			{ ...base, currency: 'USD', margin: '4' },
			{ owner: null, source_owner: null, owner_name: '', currency: 'SGD', margin: '99' }
		])
	).toEqual([
		{ currency: 'SGD', salesperson: 'Salesperson', margin: '6' },
		{ currency: 'USD', salesperson: 'Salesperson', margin: '4' }
	]);
	expect(marginSeries([base, { ...base, margin: null }])).toEqual([
		{ currency: 'SGD', salesperson: 'Salesperson', margin: null }
	]);
});
