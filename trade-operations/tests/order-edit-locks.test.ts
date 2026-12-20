import { describe, expect, it } from '@effect/vitest';
import { lineProductEditable } from '../src/lib/order-review.js';
import { canDeleteOrderLine, orderAllows, orderFormLock } from '../src/lib/order-state.js';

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
