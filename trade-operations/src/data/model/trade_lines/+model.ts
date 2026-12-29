import { model } from '@norbital-ai/fuselage';

/** What a reader who may not see costs is told of a line. */
const told = [
	'source',
	'external_code',
	'direction',
	'kind',
	'reference',
	'dated_on',
	'order',
	'order_line',
	'party',
	'product',
	'lot_number',
	'unit',
	'quantity',
	'currency',
	'net',
	'tax'
] as const;
const layers = {
	// commission is worked out from a line's order: its terms, its party and its lines
	order: { fields: 'all', party: { fields: 'all' }, lines: { fields: 'all' } },
	party: { fields: ['name', 'related_party'] },
	product: { fields: ['name', 'spec', 'category'] }
} as const;

export default model('trade_lines', {
	description: 'models.trade_lines.description',
	record_label: 'record.reference',
	fields: {
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		// `<delivery|invoice|receipt|purchase_invoice>:<document id>:<line id>`, as a payment names the line it settles
		external_code: { kind: 'text', hidden: true },
		direction: { kind: 'enum', values: ['sales', 'purchasing'] },
		kind: { kind: 'enum', values: ['delivery', 'invoice'] },
		reference: { kind: 'text' },
		dated_on: { kind: 'date' },
		order: { kind: 'ref', to: 'orders', optional: true, on_delete: 'set_null' },
		// the order line's id
		order_line: { kind: 'text', hidden: true, optional: true },
		party: { kind: 'ref', to: 'parties', optional: true },
		product: { kind: 'ref', to: 'products', optional: true },
		lot_number: { kind: 'text', optional: true },
		unit: { kind: 'text' },
		quantity: { kind: 'decimal', scale: 3 },
		currency: { kind: 'currency' },
		// goods are worth what their order sells or buys them at, an invoice what it bills; both without tax
		net: { kind: 'money', currency: 'currency', optional: true },
		tax: { kind: 'money', currency: 'currency', optional: true },
		// what the goods of a sale cost and what it leaves over that, in the ledger's currency; none until Kingdee costs them
		cost_currency: { kind: 'currency', optional: true },
		cost: { kind: 'money', currency: 'cost_currency', optional: true },
		margin: { kind: 'money', currency: 'cost_currency', optional: true }
	},
	queries: {
		default: { fields: 'all', ...layers },
		row: { fields: 'all' },
		commercial: { fields: told, ...layers },
		// the delivery costs joined to their order's date for the Finance Contract & Settlement Ledger
		ledger_costs: {
			fields: [
				'direction',
				'kind',
				'order',
				'order_line',
				'quantity',
				'unit',
				'cost_currency',
				'cost',
				'margin'
			],
			order: { fields: ['ordered_on'] }
		},
		// the invoice lines commission is counted on
		commission: {
			fields: [
				'external_code',
				'direction',
				'kind',
				'order',
				'order_line',
				'reference',
				'dated_on',
				'unit',
				'quantity',
				'currency',
				'net',
				'tax'
			]
		}
	},
	constraints: { natural_key: { unique: ['source', 'external_code'], import_key: true } },
	indexes: {
		search: { text: ['reference', 'lot_number'] },
		by_period: { on: ['direction', 'kind', 'dated_on'] },
		by_order: { on: ['order'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' },
	delete: {}
});
