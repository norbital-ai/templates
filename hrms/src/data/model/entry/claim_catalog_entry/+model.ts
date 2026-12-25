import { model } from '@norbital-ai/fuselage';
import { entryDelete, entryWrite } from '../service/entries.js';

export default model('claim_catalog_entry', {
	description: 'models.claim_catalog_entry.description',
	record_label:
		"record.employment_id.employee_number + ' · ' + record.catalog_code + ' · ' + string(record.quantity)",
	fields: {
		employment_id: { kind: 'ref', to: 'employment', inverse: 'claim_catalog_entry' },
		catalog_code: { kind: 'text' },
		// the closed run that paid it, for people to see: no calculation reads it
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			inverse: 'claim',
			optional: true,
			on_delete: 'set_null'
		},
		quantity: { kind: 'decimal', scale: 12, min: 0 },
		incurred_on: { kind: 'date' },
		evidence_file: {
			kind: 'file',
			accept: ['application/pdf', 'image/*'],
			max: '20MiB',
			optional: true
		}
	},
	// found by the employment's search text: its number or the person's name
	indexes: { search: { text: ['employment_id'] } },
	queries: {
		default: {
			fields: 'all',
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } },
			payroll_run_id: { fields: 'all' }
		},
		row: { fields: 'all' },
		payroll: {
			fields: ['catalog_code', 'incurred_on', 'quantity', 'payroll_run_id'],
			employment_id: { fields: ['employee_id'] }
		},
		// which run it is shown on
		paid: { fields: ['payroll_run_id'], payroll_run_id: { fields: ['state'] } }
	},
	create: {
		fields: ['employment_id', 'catalog_code', 'quantity', 'incurred_on', 'evidence_file'],
		transform: function* (changes, ctx) {
			return yield* entryWrite(ctx, 'claim_catalog_entry', 'create', changes);
		}
	},
	update: {
		fields: ['catalog_code', 'quantity', 'incurred_on', 'evidence_file'],
		transform: function* (changes, ctx) {
			return yield* entryWrite(ctx, 'claim_catalog_entry', 'update', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			return yield* entryDelete(ctx, 'claim_catalog_entry', changes);
		}
	}
});
