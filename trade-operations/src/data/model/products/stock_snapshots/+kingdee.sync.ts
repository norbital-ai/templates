import { Effect } from 'effect';
import { sync } from '@norbital-ai/fuselage';
import {
	columns,
	readSource,
	SourceRowInvalid,
	fromSource
} from '../../../../integration/kingdee/polling.js';
import { checked } from '../../../../integration/kingdee/order-source.js';
import { bindings } from '../../../../integration/kingdee/source-bindings.js';
import { readLotDates } from '../../../../integration/kingdee/lot-dates.js';

// fuselage-check:allow sync-unchanged -- Kingdee's stock is read first; the workspace only for the products and warehouses it names
export default sync('stock_snapshots', 'kingdee', {
	with: 'kingdee',
	report_observation: true,
	policies: ['kingdee_sync'],
	read: function* ({ cursor, instance }, ctx) {
		// an unchanged listing comes back empty: the workspace is asked for the page's products and warehouses only to map rows
		const page = yield* readSource(bindings.stock_snapshots, cursor, ctx, (row) => row);
		if (page.rows.length === 0) return fromSource({ ...page, rows: [] }, instance);
		const codes = yield* checked(() =>
			page.rows.map((row) => ({
				product: columns(row).text('product_code'),
				warehouse: columns(row).text('warehouse_code')
			}))
		);
		const productCodes = [...new Set(codes.map((code) => code.product))];
		const warehouseCodes = [...new Set(codes.map((code) => code.warehouse))];
		const { products, warehouses } = yield* Effect.all(
			{
				products: ctx.query.products({
					name: 'row',
					where: { source: { eq: instance }, external_code: { in: productCodes } },
					limit: productCodes.length
				}),
				warehouses: ctx.query.warehouses({
					name: 'row',
					where: { source: { eq: instance }, external_code: { in: warehouseCodes } },
					limit: warehouseCodes.length
				})
			},
			{ concurrency: 'unbounded' }
		);
		const productByCode = new Map(products.rows.map((p) => [p.external_code, p.id]));
		const datesOf = yield* readLotDates(ctx);
		const warehouseByCode = new Map(warehouses.rows.map((w) => [w.external_code, w.id]));
		const rows = yield* checked(() =>
			page.rows.map((row) => {
				const r = columns(row);
				const product = productByCode.get(r.text('product_code'));
				const warehouse = warehouseByCode.get(r.text('warehouse_code'));
				if (!product || !warehouse)
					throw new SourceRowInvalid({
						column: '$row',
						reason: 'Stock requires its synced product and warehouse'
					});
				return {
					$id: row.$id,
					external_code: r.text('external_code'),
					lot_number: r.text('lot_number', null),
					unit: r.text('unit', null),
					on_hand: r.decimalText('on_hand'),
					as_of: r.instant('as_of'),
					...datesOf(r.text('product_code'), r.text('lot_number', null), r.text('warehouse_code')),
					product,
					warehouse
				};
			})
		);
		return fromSource({ ...page, rows }, instance);
	}
});
