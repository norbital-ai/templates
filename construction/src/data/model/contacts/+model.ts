import { model } from '@norbital-ai/fuselage';
import { TRADE_SPECIALTIES } from '../../../service/trades/+service.js';
import { handlesOf } from '../../../service/message_intake/+service.js';
import { requeueMessages } from '../../../service/message_intake/io.js';

/**
 * Subcontractors (specialized by trade: roofing, flooring, MnE, structural, etc.), suppliers,
 * main contractors, consultants, and clients. Computed WhatsApp phone & email keys route incoming messages.
 */
export default model('contacts', {
	description: 'models.contacts.description',
	icon: 'lucide:handshake',
	record_label:
		"record.company_name != null ? record.company_name + ' · ' + record.full_name : record.full_name",
	fields: {
		full_name: { kind: 'text' },
		company_name: { kind: 'text', optional: true },
		role: {
			kind: 'enum',
			values: [
				'subcontractor',
				'supplier',
				'main_contractor',
				'client',
				'consultant',
				'architect',
				'qs',
				'site_engineer',
				'project_manager'
			],
			default: 'subcontractor'
		},
		trade_specialty: {
			kind: 'enum',
			values: [...TRADE_SPECIALTIES],
			default: 'general'
		},
		phone: { kind: 'text', format: 'phone', optional: true },
		email: { kind: 'text', format: 'email', optional: true },
		/** The partner's standard payment terms, used for documents that no contract governs. */
		payment_terms_days: { kind: 'int', min: 0, max: 180, optional: true },
		registration_no: { kind: 'text', optional: true },
		status: {
			kind: 'enum',
			values: ['active', 'inactive'],
			default: 'active'
		},
		notes: { kind: 'text', optional: true },
		email_key: { kind: 'text', computed: 'lower(email)' },
		phone_key: { kind: 'text', computed: "regex_replace(phone, r'\\D', '')" }
	},
	indexes: {
		by_email_key: { on: ['email_key'] },
		by_phone_key: { on: ['phone_key'] },
		by_trade: { on: ['trade_specialty', 'role'] },
		find: { text: ['full_name', 'company_name', 'phone', 'email', 'registration_no'] }
	},
	queries: {
		default: 'all',
		/** The mail and phone keys a sender is matched by. */
		handles: { fields: ['email_key', 'phone_key'] }
	},
	create: {
		fields: 'all',
		// only the messages from the new partner's own addresses can route differently now
		effect: function* (changes, ctx) {
			const where = handlesOf(changes.map((c) => c.after));
			if (where !== null) yield* requeueMessages(where, ctx);
		}
	},
	update: {
		fields: 'all',
		effect: function* (changes, ctx) {
			const where = handlesOf(
				changes.filter((c) => c.changed('phone', 'email')).map((c) => c.after)
			);
			if (where !== null) yield* requeueMessages(where, ctx);
		}
	},
	delete: {}
});
