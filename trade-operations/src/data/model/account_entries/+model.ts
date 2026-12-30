import { model } from '@norbital-ai/fuselage';

export default model('account_entries', {
	description: 'models.account_entries.description',
	record_label: 'record.reference',
	fields: {
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		// Kingdee's own id of the entry; `accrual:<month>` for an accrual
		external_code: { kind: 'text', hidden: true },
		// a customer's account is sales, a supplier's purchasing
		direction: { kind: 'enum', values: ['sales', 'purchasing'] },
		// an accrual is the ledger's balance for goods received and not yet invoiced: it names no supplier
		kind: { kind: 'enum', values: ['invoice', 'expense', 'receipt', 'payment', 'accrual'] },
		party: { kind: 'ref', to: 'parties', optional: true },
		reference: { kind: 'text' },
		dated_on: { kind: 'date' },
		due_on: { kind: 'date', optional: true },
		settlement: { kind: 'ref', to: 'settlements', optional: true },
		delivered_on: { kind: 'date', optional: true },
		// the salesperson or buyer Kingdee has on it, by name: who to ask where no one order says
		staff_name: { kind: 'text', optional: true },
		// the one order it bills; none where it bills several
		order: { kind: 'ref', to: 'orders', optional: true, on_delete: 'set_null' },
		currency: { kind: 'currency' },
		// what is left of it now, less than nothing on a credit note; what was settled after a day was still left on it
		remaining: { kind: 'money', currency: 'currency' },
		settled_on: { kind: 'date', optional: true },
		settlements: {
			kind: 'json',
			hidden: true,
			shape: {
				kind: 'object',
				many: true,
				fields: { on: { kind: 'date' }, amount: { kind: 'decimal', scale: 8 } }
			}
		},
		// which invoice a credit note belongs to: the one it reverses, and those Kingdee set it off against
		reverses: { kind: 'text', hidden: true, optional: true },
		offsets: {
			kind: 'json',
			hidden: true,
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					on: { kind: 'date' },
					against: { kind: 'text' },
					amount: { kind: 'decimal', scale: 8 }
				}
			}
		},
		// an invoice entered with no delivery behind it, as the VAT invoice that replaces a month-end estimate is
		standalone: { kind: 'bool', hidden: true, default: false },
		// whether Kingdee has audited this contact entry (`t_RP_Contact.FStatus > 0`)
		audited: { kind: 'bool', default: true }
	},
	queries: {
		default: {
			fields: 'all',
			source: { fields: ['name'] },
			party: { fields: ['name', 'related_party'] },
			settlement: { fields: ['name'] },
			order: { fields: 'all' }
		},
		// what the aging is worked out from: many entries at once, so no more than that
		aging: {
			fields: [
				'external_code',
				'direction',
				'kind',
				'party',
				'reference',
				'dated_on',
				'due_on',
				'delivered_on',
				'staff_name',
				'currency',
				'remaining',
				'settled_on',
				'settlements',
				'reverses',
				'offsets',
				'standalone',
				'audited'
			],
			source: { fields: ['name'] },
			party: { fields: ['name', 'related_party'] },
			settlement: { fields: ['name'] },
			order: { fields: ['number', 'owner', 'owner_name'] }
		},
		// current open receivables/payables without settlement history or joins (for dashboard overdue KPI)
		current_open: {
			fields: [
				'external_code',
				'direction',
				'kind',
				'party',
				'order',
				'dated_on',
				'due_on',
				'currency',
				'remaining',
				'reverses',
				'standalone',
				'audited'
			]
		},
		// what the trade report adds up: what is unpaid of a period's orders
		unpaid: {
			fields: ['direction', 'kind', 'currency', 'remaining'],
			order: {
				fields: ['direction', 'linked', 'voided', 'ordered_on', 'currency', 'party'],
				party: { fields: ['related_party'] }
			}
		},
		row: { fields: 'all' }
	},
	constraints: { natural_key: { unique: ['source', 'external_code'], import_key: true } },
	indexes: {
		search: { text: ['reference'] },
		by_left: { on: ['direction', 'remaining'] },
		by_settled: { on: ['direction', 'settled_on'] },
		by_party: { on: ['party'] },
		by_order: { on: ['order'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' },
	delete: {}
});
