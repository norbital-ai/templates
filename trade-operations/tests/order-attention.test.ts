import { expect, it as test } from '@effect/vitest';
import { sourceAttention } from '../src/integration/kingdee/orders.js';

const WAITS = 'Import waits for an active party, its settlement method and one employee binding';

test('many waiting orders read as one line per reason, naming the first orders, never a sentence per order', () => {
	const issues = [
		...Array.from({ length: 63 }, (_, i) => ({ order: `SO-${1000 + i}`, reason: WAITS })),
		{ order: 'SO-2000', reason: 'Kingdee party C-9 is not synchronized' }
	];
	const attention = sourceAttention(issues, true);
	expect(attention).toEqual({
		code: 'orderSource',
		message:
			`${WAITS}: 63 orders (SO-1000, SO-1001, SO-1002 and 60 more). ` +
			'Kingdee party C-9 is not synchronized: 1 order (SO-2000). ' +
			'More Kingdee orders are waiting than this ledger retries.'
	});
	expect(attention?.message.length).toBeLessThan(300);
});

test('past three reasons, the rest are counted', () => {
	const issues = ['A', 'B', 'C', 'D', 'E'].map((item, i) => ({
		order: `SO-${i}`,
		reason: `Kingdee item ${item} is not synchronized`
	}));
	expect(sourceAttention(issues, false)?.message).toBe(
		'Kingdee item A is not synchronized: 1 order (SO-0). ' +
			'Kingdee item B is not synchronized: 1 order (SO-1). ' +
			'Kingdee item C is not synchronized: 1 order (SO-2). ' +
			'2 more reasons hold other orders.'
	);
	expect(sourceAttention([], false)).toBeUndefined();
});
