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
	status: 'confirmed' as const,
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
		).toBe('errors.po_audited');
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

	it('locks line adds, deletes, pricing cells, and delivery date on audited purchase orders', () => {
		const auditedPo = {
			...baseOrder,
			direction: 'purchasing' as const,
			kingdee: { ...baseOrder.kingdee, status: 'issued' as const }
		};
		expect(canAddOrderLines(auditedPo)).toBe(false);
		expect(canDeleteOrderLine(auditedPo, '0')).toBe(false);
		expect(linePricingEditable(auditedPo)).toBe(false);
		expect(orderShipmentEditable(auditedPo)).toBe(false);

		const unauditedPo = { ...baseOrder, direction: 'purchasing' as const };
		expect(canAddOrderLines(unauditedPo)).toBe(true);
		expect(canDeleteOrderLine(unauditedPo, '0')).toBe(true);
		expect(linePricingEditable(unauditedPo)).toBe(true);
		expect(orderShipmentEditable(unauditedPo)).toBe(true);

		const auditedSo = {
			...baseOrder,
			direction: 'sales' as const,
			kingdee: { ...baseOrder.kingdee, status: 'issued' as const }
		};
		expect(canAddOrderLines(auditedSo)).toBe(true);
		expect(linePricingEditable(auditedSo)).toBe(true);
		expect(orderShipmentEditable(auditedSo)).toBe(true);
	});

	it('locks every linked SO line and preserves draft correction', () => {
		expect(canDeleteOrderLine(baseOrder, '0')).toBe(false);
		expect(canDeleteOrderLine({ ...baseOrder, status: 'draft', kingdee: null }, '0')).toBe(true);
		expect(canDeleteOrderLine(baseOrder, null)).toBe(false);
		expect(canDeleteOrderLine(baseOrder, '5')).toBe(false);
	});
});
