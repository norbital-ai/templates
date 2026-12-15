import { describe, expect, it } from '@effect/vitest';
import {
	canAddOrderLines,
	canDeleteOrderLine,
	linePricingEditable,
	lineProductEditable,
	orderFormLock,
	orderLineFormLock,
	orderShipmentEditable
} from '../src/lib/order-review.js';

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

		expect(
			orderLineFormLock({ ...baseOrder, kingdee: { ...baseOrder.kingdee, closed: true } }, 'edit')
		).toBe('errors.kingdee_ended');
		expect(
			orderLineFormLock(
				{
					...baseOrder,
					direction: 'purchasing',
					kingdee: { ...baseOrder.kingdee, status: 'issued' }
				},
				'create'
			)
		).toBeNull();
		expect(
			orderLineFormLock(
				{
					...baseOrder,
					direction: 'purchasing',
					kingdee: { ...baseOrder.kingdee, status: 'issued' }
				},
				'edit'
			)
		).toBeNull();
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
		expect(canAddOrderLines(auditedPo)).toBe(true);
		expect(canDeleteOrderLine(auditedPo, '0')).toBe(true);
		expect(canDeleteOrderLine(auditedPo, '5')).toBe(false);
		expect(linePricingEditable(auditedPo)).toBe(true);
		expect(orderShipmentEditable(auditedPo)).toBe(true);

		const auditedSo = {
			...baseOrder,
			direction: 'sales' as const,
			kingdee: { ...baseOrder.kingdee, status: 'issued' as const }
		};
		expect(canAddOrderLines(auditedSo)).toBe(true);
		expect(canDeleteOrderLine(auditedSo, '0')).toBe(true);
		expect(canDeleteOrderLine(auditedSo, null)).toBe(true);
		expect(canDeleteOrderLine(auditedSo, '5')).toBe(false);
		expect(linePricingEditable(auditedSo)).toBe(true);
		expect(orderShipmentEditable(auditedSo)).toBe(true);
	});
});
