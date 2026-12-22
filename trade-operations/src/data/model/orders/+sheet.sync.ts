import type { OrderTrade } from '../../../lib/order-trade.js';
import { Equal } from 'effect';
import { sync, type Finding } from '@norbital-ai/fuselage';
import { orderWorkbook } from '../../../lib/workbook.js';

// The table workbook: one header row per order, matched by its sequential number.
export default sync('orders', 'sheet', {
	with: 'file',
	parser: ['xlsx', 'csv'],
	schema: orderWorkbook,
	read: function* ({ records }, ctx) {
		const numbers = [...new Set(records.flatMap((r) => (r.number ? [r.number] : [])))];
		const codes = [...new Set(records.map((r) => r.party_code))];
		const warehouseCodes = [
			...new Set(records.flatMap((r) => (r.warehouse_code ? [r.warehouse_code] : [])))
		];
		const { orders, parties, warehouses } = yield* ctx.query({
			orders: {
				where: { number: { in: numbers } },
				fields: [
					'id',
					'number',
					'ledger',
					'source_order_key',
					'party',
					'owner',
					'warehouse',
					'direction',
					'ordered_on',
					'estimated_delivery_date',
					'currency',
					'tax_inclusive',
					'payment_terms',
					'trade',
					'contact',
					'party_order_no',
					'delivery_address',
					'logistics_handler',
					'contract_remarks'
				],
				limit: Math.max(1, numbers.length)
			},
			parties: {
				where: {
					or: [{ external_code: { in: codes } }, { source_number: { in: codes } }]
				},
				fields: ['id', 'source', 'external_code', 'source_number', 'name', 'kind', 'active'],
				limit: 10_000
			},
			warehouses: {
				where: {
					or: [{ external_code: { in: warehouseCodes } }, { source_number: { in: warehouseCodes } }]
				},
				fields: ['id', 'source', 'external_code', 'source_number', 'name', 'active'],
				limit: 10_000
			}
		});
		const { settlements, contacts } = yield* ctx.query({
			settlements: {
				where: {
					code: {
						in: [...new Set(records.flatMap((r) => (r.payment_terms ? [r.payment_terms] : [])))]
					}
				},
				fields: ['code', 'source'],
				limit: 10_000
			},
			contacts: {
				where: {
					party: { in: parties.rows.map((party) => party.id) },
					name: {
						in: [...new Set(records.flatMap((r) => (r.contact ? [r.contact] : [])))]
					}
				},
				fields: ['party', 'name'],
				limit: 10_000
			}
		});
		const byNumber = new Map(orders.rows.map((order) => [order.number, order]));
		const findings: Finding[] = [];
		const rows: Record<string, string | boolean | OrderTrade>[] = [];
		const text = (value: string | null | undefined) =>
			value != null && value.trim() !== '' ? value : undefined;
		for (const record of records) {
			const at = Number(record.$at ?? 0);
			const refuse = (field: string, message: string) =>
				findings.push({ at, field, severity: 'refuse', message });
			const existing = record.number ? byNumber.get(record.number) : undefined;
			if (record.number && !existing) {
				refuse('Order number', 'No order has this number. Clear it to create a new order.');
				continue;
			}
			const matches = parties.rows.filter(
				(party) =>
					party.external_code === record.party_code || party.source_number === record.party_code
			);
			const scoped = existing ? matches.filter((p) => p.source === existing.ledger) : matches;
			const party = scoped[0];
			if (scoped.length !== 1 || party === undefined) {
				refuse(
					'Party code',
					scoped.length === 0
						? 'No party has this code in the order’s ledger.'
						: 'More than one ledger has this party code. Choose a code unique to one ledger.'
				);
				continue;
			}
			const partyKind = record.direction === 'sales' ? 'customer' : 'supplier';
			if (!party.active || (party.kind !== partyKind && party.kind !== 'both')) {
				refuse('Party code', `Use an active ${partyKind} for a ${record.direction} order.`);
				continue;
			}
			const warehouse = record.warehouse_code
				? warehouses.rows.find(
						(row) =>
							row.source === party.source &&
							(row.external_code === record.warehouse_code ||
								row.source_number === record.warehouse_code)
					)
				: undefined;
			if (record.warehouse_code && (!warehouse || !warehouse.active)) {
				refuse('Warehouse code', 'No active warehouse has this code in the party’s ledger.');
				continue;
			}
			if (!existing && !record.currency) {
				refuse('Currency', 'A new order needs its currency.');
				continue;
			}
			const terms = record.payment_terms
				? settlements.rows.filter(
						(row) => row.code === record.payment_terms && row.source === party.source
					)
				: [];
			if (record.payment_terms && terms.length !== 1) {
				refuse(
					'Payment terms',
					'No Kingdee settlement method has this code in the party’s ledger.'
				);
				continue;
			}
			const named = record.contact
				? contacts.rows.filter((row) => row.party === party.id && row.name === record.contact)
				: [];
			if (record.contact && named.length !== 1) {
				refuse(
					'Contact',
					named.length === 0
						? 'The party has no contact with this name.'
						: 'The party has more than one contact with this name.'
				);
				continue;
			}
			const row: Record<string, string | boolean | OrderTrade> = {
				party: party.id,
				direction: record.direction
			};
			if (terms[0]) row.payment_terms = terms[0].id;
			if (named[0]) row.contact = named[0].id;
			const kind =
				record.trade_kind ??
				existing?.trade.kind ??
				(record.shipping_terms ? 'foreign' : 'domestic');
			if (kind === 'domestic' && record.shipping_terms) {
				refuse('Order type', 'Use only the fields for the selected order type.');
				continue;
			}
			const prior = existing?.trade.kind === 'foreign' ? existing.trade : null;
			row.trade =
				kind === 'foreign'
					? {
							...prior,
							kind,
							...(record.shipping_terms ? { shipping_terms: record.shipping_terms } : {})
						}
					: { kind };
			if (record.delivery_date) row.estimated_delivery_date = String(record.delivery_date);
			if (record.currency) row.currency = record.currency;
			if (existing) {
				if (existing.source_order_key == null) {
					refuse(
						'Order number',
						'This order has no import key yet. Save it once in the app, then retry.'
					);
					continue;
				}
				row.source_order_key = existing.source_order_key;
			}
			if (warehouse) row.warehouse = warehouse.id;
			const owner = text(record.owner);
			if (owner) row.owner = owner;
			const handler = text(record.logistics_handler);
			if (handler) row.logistics_handler = handler;
			for (const field of ['party_order_no', 'delivery_address', 'contract_remarks'] as const) {
				const value = text(record[field]);
				if (value !== undefined) row[field] = value;
			}
			if (record.ordered_on != null) row.ordered_on = String(record.ordered_on);
			if (record.tax_inclusive != null) row.tax_inclusive = record.tax_inclusive;
			const before = new Map<string, unknown>(existing ? Object.entries(existing) : []);
			const changed =
				existing === undefined ||
				Object.entries(row).some(
					([field, value]) =>
						field !== 'source_order_key' && !Equal.equals(before.get(field), value)
				);
			if (changed) rows.push(row);
		}
		return { rows, findings };
	},
	write: function* (_input, ctx) {
		const { orders } = yield* ctx.query({
			orders: {
				fields: [
					'number',
					'direction',
					'party',
					'owner',
					'warehouse',
					'ordered_on',
					'estimated_delivery_date',
					'currency',
					'tax_inclusive',
					'trade',
					'party_order_no',
					'delivery_address',
					'logistics_handler',
					'contract_remarks'
				],
				order_by: { number: 'asc' },
				limit: 10000,
				payment_terms: { fields: ['code'] },
				contact: { fields: ['name'] }
			}
		});
		if (orders.rows.length === 0) return [];
		const partyIds = [...new Set(orders.rows.map((order) => order.party))];
		const warehouseIds = [
			...new Set(orders.rows.flatMap((order) => (order.warehouse ? [order.warehouse] : [])))
		];
		const { parties, warehouses } = yield* ctx.query({
			parties: {
				where: { id: { in: partyIds } },
				fields: ['external_code'],
				limit: partyIds.length
			},
			warehouses: {
				where: { id: { in: warehouseIds } },
				fields: ['external_code'],
				limit: Math.max(1, warehouseIds.length)
			}
		});
		const partyCode = new Map(parties.rows.map((party) => [party.id, party.external_code]));
		const warehouseCode = new Map(
			warehouses.rows.map((warehouse) => [warehouse.id, warehouse.external_code])
		);
		const date = <T>(value: T | null | undefined) => value ?? null;
		const exported = [];
		for (const order of orders.rows) {
			const party_code = partyCode.get(order.party);
			if (party_code === undefined) return yield* ctx.refuse('errors.evidence_sealed');
			const warehouse_code = order.warehouse === null ? '' : warehouseCode.get(order.warehouse);
			if (warehouse_code === undefined) return yield* ctx.refuse('errors.evidence_sealed');
			exported.push({
				trade_kind: order.trade.kind,
				delivery_date: date(order.estimated_delivery_date),
				number: order.number,
				direction: order.direction,
				party_code,
				owner: order.owner,
				warehouse_code,
				ordered_on: date(order.ordered_on),
				currency: order.currency,
				tax_inclusive: order.tax_inclusive,
				payment_terms: date(order.payment_terms?.code),
				shipping_terms: order.trade.kind === 'foreign' ? date(order.trade.shipping_terms) : null,
				contact: date(order.contact?.name),
				party_order_no: date(order.party_order_no),
				delivery_address: date(order.delivery_address),
				logistics_handler: date(order.logistics_handler),
				contract_remarks: date(order.contract_remarks)
			});
		}
		return exported;
	}
});
