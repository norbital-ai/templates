import type { InputFields } from '@norbital-ai/fuselage';
import { incoterms } from './order-trade.js';

/**
 * Workbook schemas: one column set per table, shared by Import, Download template and Export.
 * Reference values are the source code (not the row id), so a sheet survives a re-import.
 */
export const orderWorkbook = {
	number: { kind: 'text', optional: true },
	direction: { kind: 'enum', values: ['sales', 'purchasing'] },
	trade_kind: { kind: 'enum', values: ['domestic', 'foreign'], optional: true },
	delivery_date: { kind: 'date', optional: true },
	party_code: { kind: 'text' },
	owner: { kind: 'text', optional: true },
	warehouse_code: { kind: 'text', optional: true },
	ordered_on: { kind: 'date', optional: true },
	currency: { kind: 'currency', optional: true },
	tax_inclusive: { kind: 'bool', optional: true },
	// the Kingdee settlement method's code
	payment_terms: { kind: 'text', optional: true },
	shipping_terms: { kind: 'enum', values: incoterms, optional: true },
	// the name of one of the party's contacts
	contact: { kind: 'text', optional: true },
	party_order_no: { kind: 'text', optional: true },
	delivery_address: { kind: 'text', optional: true },
	logistics_handler: { kind: 'text', optional: true },
	contract_remarks: { kind: 'text', optional: true }
} as const satisfies InputFields;

export const orderLineWorkbook = {
	order_number: { kind: 'text' },
	line_key: { kind: 'text', optional: true },
	product_code: { kind: 'text' },
	quantity: { kind: 'number' },
	unit_price: { kind: 'number', optional: true },
	discount_pct: { kind: 'number', optional: true },
	tax_rate: { kind: 'number', optional: true }
} as const satisfies InputFields;

export const partyWorkbook = {
	ledger: { kind: 'text' },
	external_code: { kind: 'text' },
	source_number: { kind: 'text', optional: true },
	name: { kind: 'text' },
	kind: { kind: 'enum', values: ['customer', 'supplier', 'both'] },
	currency: { kind: 'currency' },
	active: { kind: 'bool' },
	related_party: { kind: 'bool', optional: true },
	address: { kind: 'text', optional: true },
	phone: { kind: 'text', optional: true }
} as const satisfies InputFields;

export const warehouseWorkbook = {
	ledger: { kind: 'text' },
	external_code: { kind: 'text' },
	source_number: { kind: 'text', optional: true },
	name: { kind: 'text' },
	address: { kind: 'text', optional: true },
	group_code: { kind: 'text', optional: true },
	active: { kind: 'bool' }
} as const satisfies InputFields;

export const commissionRuleWorkbook = {
	code: { kind: 'text', default: 'default' },
	currency: { kind: 'currency' },
	effective_on: { kind: 'date' },
	effective_until: { kind: 'date', optional: true },
	basis_unit: { kind: 'text', optional: true },
	fixed_rate: { kind: 'number' },
	spread_pct: { kind: 'number' },
	eligibility_expression: { kind: 'text' },
	amount_expression: { kind: 'text' },
	parameters: { kind: 'text', optional: true },
	paid_by: { kind: 'enum', values: ['payment_terms', 'thirty_days'], optional: true },
	active: { kind: 'bool', optional: true }
} as const satisfies InputFields;
