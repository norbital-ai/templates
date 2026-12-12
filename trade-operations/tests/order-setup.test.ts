import { expect, it } from '@effect/vitest';
import { orderMapping, orderSetup } from '../src/integration/kingdee/configuration.js';
import { validSalesOrigin } from '../src/lib/sales-fact-fields.js';

const account = '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222';
const ready = {
	writeAccount: account,
	baseCurrency: 'EUR',
	branchNo: '2',
	billerId: '4',
	currencyBindings: JSON.stringify({
		EUR: { id: '10', base: true },
		JPY: { id: '14', base: false }
	}),
	settlementRules: JSON.stringify({ NET: { creditDays: 18, fromMonthEnd: false } })
};
it('read access does not imply a sales, purchase or approval mapping', () => {
	expect(orderSetup({ baseCurrency: 'EUR' })).toMatchObject({ field: 'writeAccount' });
	for (const [field, patch] of [
		['billerId', { billerId: '0' }],
		['billerId', { billerId: '9999999999' }],
		['approverId', { directApproveOrders: true, approverId: '-1' }],
		['approverId', { directApprovePurchaseOrders: true, approverId: '-1' }],
		['branchNo', { branchNo: ' ' }],
		['currencyBindings', { currencyBindings: '{' }],
		['currencyBindings', { baseCurrency: 'JPY' }],
		['settlementRules', { settlementRules: '{}' }]
	] as const)
		expect(orderSetup({ ...ready, ...patch })).toMatchObject({ kind: 'incomplete', field });
	const setup = orderSetup(ready);
	expect(orderMapping(setup, 'sales', 'JPY', 'NET')).toMatchObject({
		kind: 'ready',
		denomination: { id: '14' }
	});
	expect(orderMapping(setup, 'sales', 'SGD', 'NET')).toMatchObject({ field: 'currencyBindings' });
	expect(orderMapping(setup, 'sales', 'JPY', 'toString')).toMatchObject({
		field: 'settlementRules'
	});
	expect(orderMapping(setup, 'purchasing', 'JPY', 'NET')).toMatchObject({
		field: 'purchaseAccount'
	});
	expect(
		orderMapping(orderSetup({ ...ready, purchaseAccount: account }), 'purchasing', 'JPY', 'NET')
	).toMatchObject({ kind: 'ready' });
});
it('standalone invoice dimensions cannot be confused with linked order data', () => {
	for (const kind of ['shipment', 'invoice', 'return', 'invoice_only']) {
		for (const linked of [true, false])
			for (const dimensions of [true, false]) {
				const row = {
					kind,
					order: linked ? 'example' : null,
					source_dimensions: dimensions ? { product: 'Example' } : null
				};
				expect(validSalesOrigin(row), JSON.stringify(row)).toBe(
					kind === 'invoice_only' ? dimensions && !linked : !dimensions
				);
			}
	}
});
