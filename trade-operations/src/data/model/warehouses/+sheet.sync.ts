import { sync } from '@norbital-ai/fuselage';
import { warehouseWorkbook } from '../../../service/order_trade/+service.js';

export default sync('warehouses', 'sheet', {
	with: 'file',
	parser: ['xlsx', 'csv'],
	schema: warehouseWorkbook,
	write: function* (_input, ctx) {
		const warehouses = yield* ctx.query.warehouses({
			name: 'row',
			order_by: { external_code: 'asc' },
			limit: 10000
		});
		return warehouses.rows.map((warehouse) => ({
			ledger: warehouse.source,
			external_code: warehouse.external_code,
			source_number: warehouse.source_number ?? '',
			name: warehouse.name,
			address: warehouse.address_override?.trim() || warehouse.address || '',
			group_code: warehouse.group_code ?? '',
			active: warehouse.active
		}));
	}
});
