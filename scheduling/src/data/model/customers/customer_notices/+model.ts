import { model } from '@norbital-ai/fuselage';
import { DELIVERY, moves } from '../../../../lib/notice-delivery.js';

/**
 * Outbound notice to a customer about their booking or appointment. Sent on WhatsApp via
 * `deliver_notices` and by email via the `mail` sync whenever the customer has an email address.
 * Its text, address and the customer's reply are theirs, so it opts into erasure (`customers_erase`).
 */
export default model('customer_notices', {
	description: 'models.customer_notices.description',
	icon: 'lucide:mail',
	record_label: 'record.subject',
	fields: {
		customer: { kind: 'ref', to: 'customers', inverse: 'notices', owned: true },
		appointment: { kind: 'ref', to: 'appointments', optional: true, on_delete: 'set_null' },
		subject: { kind: 'text', max: 300 },
		body: { kind: 'text', max: 4000 },
		/** The WhatsApp message `deliver_notices` queued; its own status says how it went. */
		whatsapp_message: {
			kind: 'ref',
			to: 'sys_message',
			inverse: 'customer_notices',
			optional: true,
			on_delete: 'set_null'
		},
		/** Why WhatsApp could not queue it (no account, a refused send): the notice was not sent there. */
		whatsapp_error: { kind: 'text', optional: true },
		to_address: { kind: 'text', optional: true },
		delivery: { kind: 'enum', values: DELIVERY, optional: true },
		delivery_reason: { kind: 'text', optional: true },
		sent_at: { kind: 'instant', optional: true },
		delivered_at: { kind: 'instant', optional: true },
		delivery_presumed: { kind: 'bool', optional: true },
		opened_at: { kind: 'instant', optional: true },
		replied_at: { kind: 'instant', optional: true },
		reply_excerpt: { kind: 'text', optional: true },
		auto_replied_at: { kind: 'instant', optional: true }
	},
	indexes: { find: { text: ['subject', 'appointment'] } },
	outputs: {
		default: {
			fields: 'all',
			whatsapp_message: { fields: ['status', 'sent_at', 'error'] },
			customer: 'all',
			appointment: {
				fields: ['number', 'address'],
				provider: { fields: ['name'] },
				booking: {
					fields: ['number'],
					customer: { fields: ['name', 'phone', 'email', 'address'] },
					service: { fields: ['name'] }
				}
			}
		},
		customer: {
			fields: ['customer', 'appointment', 'subject', 'body'],
			customer: { fields: ['name'] },
			appointment: {
				fields: ['number', 'address'],
				provider: { fields: ['name'] },
				booking: {
					fields: ['number'],
					customer: { fields: ['name', 'phone', 'email', 'address'] },
					service: { fields: ['name'] }
				}
			}
		}
	},
	create: {
		fields: ['customer', 'appointment', 'subject', 'body'],
		transform: function* (changes, ctx) {
			const ids = [...new Set(changes.map((c) => c.after.customer))];
			const { rows: customers } = (yield* ctx.query({
				customers: {
					as_of: 'act',
					where: { id: { in: ids } },
					fields: ['email'],
					limit: ids.length + 1
				}
			})).customers;
			const email = new Map(customers.map((c) => [c.id, c.email]));
			return changes.map(({ set, after }) => {
				const to = email.get(after.customer) ?? null;
				return { ...set, to_address: to, delivery: to === null ? null : ('queued' as const) };
			});
		},
		effect: function* (changes, ctx) {
			const ids = changes.map((c) => c.after.id).sort();
			yield* ctx.schedule('deliver_notices', { ids }, { key: `deliver-notices:${ids.join(',')}` });
		}
	},
	update: {
		fields: { exclude: ['appointment', 'subject', 'body', 'to_address'] },
		transform: function* (changes) {
			return changes.map(({ before, set }) =>
				set.delivery == null || moves(before.delivery, set.delivery) ? set : {}
			);
		}
	},
	erase: { fields: ['body', 'to_address', 'reply_excerpt'] }
});
