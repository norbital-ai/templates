import { describe, expect, it } from '@effect/vitest';
import { lineProductEditable } from '../src/lib/order-review.js';
import { canDeleteOrderLine, orderAllows, orderFormLock } from '../src/lib/order-state.js';
import { partyCurrency, tradeStart } from '../src/lib/order-trade.js';

const baseOrder = {
	direction: 'sales' as const,
	linked: true,
	archived: false,
	kingdee: {
		fid: '1',
		reference: 'SEORD0001',
		version: '1',
		status: 'draft' as const,
		closed: false,
		exchange_rate: '1'
	}
};

describe('Kingdee order and line edit locks', () => {
	it('locks the entire order and line form on archived, closed, or voided Kingdee orders', () => {
		expect(orderFormLock({ ...baseOrder, archived: true })).toBe('component.order_archived');
		expect(orderFormLock({ ...baseOrder, kingdee: { ...baseOrder.kingdee, closed: true } })).toBe(
			'errors.kingdee_ended'
		);
		expect(orderFormLock({ ...baseOrder, kingdee: { ...baseOrder.kingdee, status: 'void' } })).toBe(
			'errors.kingdee_ended'
		);
		expect(orderFormLock(baseOrder)).toBeNull();
	});

	it('locks product on saved lines while allowing it on new lines', () => {
		expect(lineProductEditable('create')).toBe(true);
		expect(lineProductEditable('edit')).toBe(false);
		expect(lineProductEditable('view')).toBe(false);
	});

	it('keeps active audited sales and purchase orders editable for lines, pricing, and delivery dates', () => {
		const auditedPo = {
			...baseOrder,
			direction: 'purchasing' as const,
			kingdee: { ...baseOrder.kingdee, status: 'issued' as const }
		};
		expect(orderAllows(auditedPo, 'edit')).toBe(true);
		expect(canDeleteOrderLine(auditedPo, '0')).toBe(true);
		expect(canDeleteOrderLine(auditedPo, '5')).toBe(false);

		const auditedSo = {
			...baseOrder,
			direction: 'sales' as const,
			kingdee: { ...baseOrder.kingdee, status: 'issued' as const }
		};
		expect(orderAllows(auditedSo, 'edit')).toBe(true);
		expect(canDeleteOrderLine(auditedSo, '0')).toBe(true);
		expect(canDeleteOrderLine(auditedSo, null)).toBe(true);
		expect(canDeleteOrderLine(auditedSo, '5')).toBe(false);
	});
});

describe('What a new order starts with, sales or purchase', () => {
	it('is priced with its tax when domestic, unless it was opened with another answer', () => {
		expect(tradeStart('domestic', {})).toEqual({
			tax_inclusive: true,
			trade: { kind: 'domestic' }
		});
		expect(tradeStart('foreign', {}).tax_inclusive).toBe(false);
		expect(tradeStart('domestic', { tax_inclusive: false }).tax_inclusive).toBe(false);
	});

	it('takes the currency of the party picked, until someone types another', () => {
		const order = { trade: 'domestic', currency: null, typed: false };
		expect(partyCurrency(order, undefined, 'CNY')).toBe('CNY');
		// what the party before it brought goes with that party
		expect(partyCurrency({ ...order, currency: 'CNY', typed: true }, 'CNY', 'USD')).toBe('USD');
		expect(partyCurrency({ ...order, currency: 'EUR', typed: true }, 'CNY', 'USD')).toBeNull();
		expect(partyCurrency({ ...order, trade: 'foreign' }, undefined, 'CNY')).toBeNull();
	});
});
