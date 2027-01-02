import type { SourceProjection } from './sql.js';
import { currency, Instant, SourceRowInvalid, type SqlRow } from './polling.js';

const ref = (tableAlias: string, name: string) => ({ tableAlias, name });
const column = (tableAlias: string, name: string) => ({ column: ref(tableAlias, name) });

/** KIS physical read bindings. FNumber is a display number; FItemID is the stable identity. */
export const bindings = {
	parties: {
		table: { schema: 'dbo', name: 't_Item' },
		alias: 'parties',
		key: 'external_code',
		columns: [
			'external_code',
			'source_number',
			'item_class',
			'deleted',
			'unused',
			'customer_name',
			'customer_deleted',
			'customer_address',
			'customer_phone',
			'customer_mobile',
			'supplier_name',
			'supplier_deleted',
			'supplier_address',
			'supplier_phone',
			'supplier_mobile'
		],
		fields: {
			external_code: column('parties', 'FItemID'),
			source_number: column('parties', 'FNumber'),
			item_class: column('parties', 'FItemClassID'),
			deleted: column('parties', 'FDeleted'),
			unused: column('parties', 'FUnUsed'),
			customer_name: column('customer', 'FName'),
			customer_deleted: column('customer', 'FDeleted'),
			customer_address: column('customer', 'FAddress'),
			customer_phone: column('customer', 'FPhone'),
			customer_mobile: column('customer', 'FMobilePhone'),
			supplier_name: column('supplier', 'FName'),
			supplier_deleted: column('supplier', 'FDeleted'),
			supplier_address: column('supplier', 'FAddress'),
			supplier_phone: column('supplier', 'FPhone'),
			supplier_mobile: column('supplier', 'FMobilePhone')
		},
		joins: [
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_Organization' },
				alias: 'customer',
				on: [{ left: ref('parties', 'FItemID'), right: ref('customer', 'FItemID') }]
			},
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_Supplier' },
				alias: 'supplier',
				on: [{ left: ref('parties', 'FItemID'), right: ref('supplier', 'FItemID') }]
			}
		],
		filters: [
			{ field: ref('parties', 'FItemClassID'), op: 'in', value: [1, 8] },
			{ field: ref('parties', 'FDetail'), op: 'eq', value: 1 }
		],
		rowversions: [
			ref('parties', 'FModifyTime'),
			ref('customer', 'FModifyTime'),
			ref('supplier', 'FModifyTime')
		],
		texts: ['external_code']
	},
	products: {
		table: { schema: 'dbo', name: 't_Item' },
		alias: 'products',
		key: 'external_code',
		columns: [
			'external_code',
			'source_number',
			'name',
			'spec',
			'category',
			'producing_area',
			'brand',
			'brand_en',
			'unit',
			'deleted',
			'unused',
			'detail_deleted',
			'tax_rate'
		],
		decimals: ['tax_rate'],
		fields: {
			external_code: column('products', 'FItemID'),
			source_number: column('products', 'FNumber'),
			name: column('products', 'FName'),
			spec: column('detail', 'FModel'),
			category: column('category', 'FName'),
			producing_area: column('detail', 'FProducingArea'),
			brand: column('brand', 'FItemID'),
			brand_en: column('detail', 'F_102'),
			unit: column('unit', 'FName'),
			deleted: column('products', 'FDeleted'),
			unused: column('products', 'FUnUsed'),
			detail_deleted: column('detail', 'FDeleted'),
			tax_rate: column('detail', 'FTaxRate')
		},
		joins: [
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_ICItem' },
				alias: 'detail',
				on: [{ left: ref('products', 'FItemID'), right: ref('detail', 'FItemID') }]
			},
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_Item' },
				alias: 'unit',
				on: [{ left: ref('detail', 'FUnitID'), right: ref('unit', 'FItemID') }],
				where: { FItemClassID: 7 }
			},
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_Item' },
				alias: 'brand',
				on: [{ left: ref('detail', 'FComBrandID'), right: ref('brand', 'FItemID') }],
				where: { FItemClassID: 2038, FDetail: 1 }
			},
			// KIS item class 2037 (商品类别): uncategorised rows point at '*'
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_Item' },
				alias: 'category',
				on: [{ left: ref('detail', 'FComCategoryID'), right: ref('category', 'FItemID') }],
				where: { FItemClassID: 2037 }
			}
		],
		filters: [
			{ field: ref('products', 'FItemClassID'), op: 'eq', value: 4 },
			{ field: ref('products', 'FDetail'), op: 'eq', value: 1 }
		],
		// Keep the deleted detail joined so its own change marker remains visible.
		rowversions: [
			ref('products', 'FModifyTime'),
			ref('detail', 'FModifyTime'),
			ref('unit', 'FModifyTime'),
			ref('brand', 'FModifyTime'),
			ref('category', 'FModifyTime')
		],
		texts: ['external_code', 'brand']
	},
	warehouses: {
		table: { schema: 'dbo', name: 't_Item' },
		alias: 'warehouses',
		key: 'external_code',
		columns: [
			'external_code',
			'source_number',
			'name',
			'address',
			'group_code',
			'group_name',
			'deleted',
			'unused'
		],
		fields: {
			external_code: column('warehouses', 'FItemID'),
			source_number: column('warehouses', 'FNumber'),
			name: column('warehouses', 'FName'),
			address: column('detail', 'FAddress'),
			group_code: column('parent', 'FNumber'),
			group_name: column('parent', 'FName'),
			deleted: column('warehouses', 'FDeleted'),
			unused: column('warehouses', 'FUnUsed')
		},
		joins: [
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_Stock' },
				alias: 'detail',
				on: [{ left: ref('warehouses', 'FItemID'), right: ref('detail', 'FItemID') }]
			},
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_Item' },
				alias: 'parent',
				on: [{ left: ref('warehouses', 'FParentID'), right: ref('parent', 'FItemID') }],
				where: { FItemClassID: 5, FDetail: 0 }
			}
		],
		filters: [
			{ field: ref('warehouses', 'FItemClassID'), op: 'eq', value: 5 },
			{ field: ref('warehouses', 'FDetail'), op: 'eq', value: 1 }
		],
		rowversions: [
			ref('warehouses', 'FModifyTime'),
			ref('detail', 'FModifyTime'),
			ref('parent', 'FModifyTime')
		],
		texts: ['external_code']
	},
	stock_snapshots: {
		// 2: each lot's first receipt; 3: its arrival in the warehouse and last delivery
		revision: 3,
		table: { schema: 'dbo', name: 'ICInventory' },
		alias: 'stock_snapshots',
		key: 'external_code',
		keyParts: ['item_id', 'warehouse_id', 'lot_number'],
		columns: ['item_id', 'warehouse_id', 'lot_number', 'unit', 'on_hand'],
		// most ICInventory rows are spent lots: the listing carries stock only, and a lot that runs out leaves it
		filters: [{ field: ref('stock_snapshots', 'FQty'), op: 'ne', value: 0 }],
		fields: {
			item_id: column('stock_snapshots', 'FItemID'),
			warehouse_id: column('stock_snapshots', 'FStockID'),
			lot_number: column('stock_snapshots', 'FBatchNo'),
			unit: column('unit', 'FName'),
			on_hand: { aggregate: 'sum', column: ref('stock_snapshots', 'FQty') }
		},
		joins: [
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_ICItem' },
				alias: 'detail',
				on: [{ left: ref('stock_snapshots', 'FItemID'), right: ref('detail', 'FItemID') }],
				where: { FDeleted: 0 }
			},
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_Item' },
				alias: 'unit',
				on: [{ left: ref('detail', 'FUnitID'), right: ref('unit', 'FItemID') }],
				where: { FItemClassID: 7 }
			}
		],
		groupBy: [
			ref('stock_snapshots', 'FItemID'),
			ref('stock_snapshots', 'FStockID'),
			ref('stock_snapshots', 'FBatchNo'),
			ref('unit', 'FName')
		],
		texts: ['item_id', 'warehouse_id'],
		decimals: ['on_hand']
	},
	// the one contact KIS keeps on a customer or supplier master
	contacts: {
		table: { schema: 'dbo', name: 't_Item' },
		alias: 'contacts',
		key: 'external_code',
		columns: [
			'external_code',
			'item_class',
			'customer_contact',
			'customer_mobile',
			'customer_phone',
			'customer_email',
			'supplier_contact',
			'supplier_mobile',
			'supplier_phone',
			'supplier_email'
		],
		fields: {
			external_code: column('contacts', 'FItemID'),
			item_class: column('contacts', 'FItemClassID'),
			customer_contact: column('customer', 'FContact'),
			customer_mobile: column('customer', 'FMobilePhone'),
			customer_phone: column('customer', 'FPhone'),
			customer_email: column('customer', 'FEmail'),
			supplier_contact: column('supplier', 'FContact'),
			supplier_mobile: column('supplier', 'FMobilePhone'),
			supplier_phone: column('supplier', 'FPhone'),
			supplier_email: column('supplier', 'FEmail')
		},
		joins: [
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_Organization' },
				alias: 'customer',
				on: [{ left: ref('contacts', 'FItemID'), right: ref('customer', 'FItemID') }]
			},
			{
				kind: 'left',
				table: { schema: 'dbo', name: 't_Supplier' },
				alias: 'supplier',
				on: [{ left: ref('contacts', 'FItemID'), right: ref('supplier', 'FItemID') }]
			}
		],
		filters: [
			{ field: ref('contacts', 'FItemClassID'), op: 'in', value: [1, 8] },
			{ field: ref('contacts', 'FDetail'), op: 'eq', value: 1 }
		],
		rowversions: [
			ref('contacts', 'FModifyTime'),
			ref('customer', 'FModifyTime'),
			ref('supplier', 'FModifyTime')
		],
		texts: ['external_code']
	},
	// KIS settlement methods (结算方式): an order's payment terms name one; FItemID <> 0 excludes Kingdee's `*` sentinel.
	settlements: {
		table: { schema: 'dbo', name: 't_Settle' },
		alias: 'settlements',
		key: 'external_code',
		columns: ['external_code', 'code', 'name', 'deleted'],
		fields: {
			external_code: column('settlements', 'FItemID'),
			code: column('settlements', 'FNumber'),
			name: column('settlements', 'FName'),
			deleted: column('settlements', 'FDeleted')
		},
		filters: [{ field: ref('settlements', 'FItemID'), op: 'ne', value: 0 }],
		revision: 1,
		texts: ['external_code']
	},
	// KIS item class 3001 (包装规格): an order line names one
	// KIS item class 2038 (商品品牌)
	brands: {
		table: { schema: 'dbo', name: 't_Item' },
		alias: 'brands',
		key: 'external_code',
		columns: ['external_code', 'source_number', 'name', 'deleted', 'unused'],
		fields: {
			external_code: column('brands', 'FItemID'),
			source_number: column('brands', 'FNumber'),
			name: column('brands', 'FName'),
			deleted: column('brands', 'FDeleted'),
			unused: column('brands', 'FUnUsed')
		},
		filters: [
			{ field: ref('brands', 'FItemClassID'), op: 'eq', value: 2038 },
			{ field: ref('brands', 'FDetail'), op: 'eq', value: 1 }
		],
		rowversions: [ref('brands', 'FModifyTime')],
		texts: ['external_code']
	},
	packagings: {
		table: { schema: 'dbo', name: 't_Item' },
		alias: 'packagings',
		key: 'external_code',
		columns: ['external_code', 'source_number', 'name', 'deleted', 'unused'],
		fields: {
			external_code: column('packagings', 'FItemID'),
			source_number: column('packagings', 'FNumber'),
			name: column('packagings', 'FName'),
			deleted: column('packagings', 'FDeleted'),
			unused: column('packagings', 'FUnUsed')
		},
		filters: [
			{ field: ref('packagings', 'FItemClassID'), op: 'eq', value: 3001 },
			{ field: ref('packagings', 'FDetail'), op: 'eq', value: 1 }
		],
		rowversions: [ref('packagings', 'FModifyTime')],
		texts: ['external_code']
	}
} satisfies Record<string, SourceProjection>;

type SourceBindingName = keyof typeof bindings;
type SourceConfiguration = { readonly baseCurrency: string };

/** Translate verified source fields only; observation time is not a Kingdee modification time. */
export function normalizeSourceRow(
	alias: SourceBindingName,
	row: SqlRow,
	configuration: SourceConfiguration,
	observedAt: string
): SqlRow {
	const invalid = (column: string, reason: string): never => {
		throw new SourceRowInvalid({ column, reason });
	};
	const text = (name: string, optional = false): string | null => {
		const value = row[name];
		if ((value === null || value === undefined) && optional) return null;
		if (typeof value !== 'string') return invalid(name, 'Expected Kingdee text');
		const result = value.trim();
		if (result === '') {
			if (optional) return null;
			return invalid(name, 'Required Kingdee text is empty');
		}
		return result;
	};
	const integer = (name: string): bigint => {
		const value = row[name];
		if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
		if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
		return invalid(name, 'Expected an exact Kingdee integer');
	};
	const flag = (name: string, optional = false): boolean => {
		const value = row[name];
		if ((value === null || value === undefined) && optional) return false;
		return typeof value === 'boolean' ? value : integer(name) !== 0n;
	};
	/** Whether the master is a customer's (class 1) or a supplier's (class 8). */
	const sideOf = () => {
		const itemClass = integer('item_class');
		if (itemClass !== 1n && itemClass !== 8n)
			return invalid('item_class', 'Expected a Kingdee customer or supplier class');
		return itemClass === 1n ? 'customer' : 'supplier';
	};
	let observed: string;
	try {
		observed = Instant(observedAt);
	} catch {
		return invalid('observedAt', 'Expected an ISO observation instant');
	}
	if (alias === 'contacts') {
		const side = sideOf();
		return {
			...row,
			external_code: integer('external_code').toString(),
			name: text(`${side}_contact`, true),
			phone: text(`${side}_mobile`, true) ?? text(`${side}_phone`, true),
			email: text(`${side}_email`, true)
		};
	}
	if (alias === 'settlements') {
		const code = text('code');
		return {
			...row,
			external_code: integer('external_code').toString(),
			code,
			name: text('name', true) ?? code,
			active: !flag('deleted'),
			source_updated_at: observed
		};
	}
	if (alias === 'stock_snapshots')
		return {
			...row,
			external_code: text('__key'),
			product_code: integer('item_id').toString(),
			warehouse_code: integer('warehouse_id').toString(),
			lot_number: text('lot_number', true),
			unit: text('unit', true),
			as_of: observed
		};
	let baseCurrency: string;
	try {
		baseCurrency = currency(configuration.baseCurrency);
	} catch {
		return invalid('baseCurrency', 'Configure the verified account-set base currency');
	}
	const common = {
		external_code: integer('external_code').toString(),
		source_number: text('source_number', true),
		active: !flag('deleted') && !flag('unused', true),
		source_updated_at: observed
	};
	if (alias === 'packagings' || alias === 'brands')
		return { ...row, ...common, name: text('name') };
	if (alias === 'parties') {
		const side = sideOf();
		return {
			...row,
			...common,
			name: text(`${side}_name`),
			kind: side,
			currency: baseCurrency,
			active: common.active && !flag(`${side}_deleted`),
			address: text(`${side}_address`, true),
			phone: text(`${side}_phone`, true) ?? text(`${side}_mobile`, true)
		};
	}
	if (alias === 'products') {
		const rawCategory = text('category', true);
		return {
			...row,
			...common,
			name: text('name'),
			spec: text('spec', true),
			category: rawCategory === '*' ? null : rawCategory,
			unit: text('unit', true),
			tax_rate: text('tax_rate', true),
			active: common.active && !flag('detail_deleted', true)
		};
	}
	const group_code = text('group_code', true);
	return {
		...row,
		...common,
		name: text('name'),
		address: text('address', true),
		group_code,
		group_name: text('group_name', true) ?? group_code,
		active: common.active && group_code !== null
	};
}
