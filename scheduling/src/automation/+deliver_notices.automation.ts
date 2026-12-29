import { automation } from '@norbital-ai/fuselage';
import { Unavailable } from '@norbital-ai/fuselage/errors';
import { Effect } from 'effect';
import { whatsapp } from '../service/dispatch/+service.ts';
import { whatsappAccount } from '../service/dispatch/io.ts';
import { deliverNoticeRows } from '../service/notice_delivery/io.ts';

/** Sends customer notices through the workspace WhatsApp connection and records each one's message, or why none went. */
export default automation({
	description: 'automations.deliver_notices.description',
	input: { ids: { kind: 'ref', to: 'customer_notices', many: true, min_items: 1 } },
	policies: ['dispatch_automation'],
	concurrency: { max: 1 },
	run: function* ({ ids }, ctx) {
		const { rows } = yield* ctx.query.customer_notices({
			name: 'default',
			where: {
				id: { in: ids },
				whatsapp_message: { is_null: true },
				whatsapp_error: { is_null: true }
			},
			limit: ids.length + 1,
			// a write holds only while what its run read stands, and the mail reports its delivery at the same time
			omit: [
				'whatsapp_message',
				'appointment',
				'delivery',
				'delivery_reason',
				'sent_at',
				'delivered_at',
				'delivery_presumed',
				'opened_at',
				'replied_at',
				'reply_excerpt',
				'auto_replied_at'
			]
		});
		const account = rows.length === 0 ? null : yield* whatsappAccount(ctx);
		yield* deliverNoticeRows(
			rows.flatMap(({ customer, ...n }) => (customer === null ? [] : [{ ...n, customer }])),
			(n) =>
				account === null
					? // recorded on the notice as its reason, so it is words people read
						Effect.fail(
							new Unavailable({
								facility: 'whatsapp',
								reason: 'No active workspace WhatsApp account is connected.'
							})
						)
					: ctx.send(account, {
							to: whatsapp(n.customer.phone),
							text: `${n.subject}\n\n${n.body}`,
							about: { model: 'customer_notices', id: n.id }
						}),
			(set) =>
				ctx.update.customer_notices(set, {
					key: `notices:${set
						.map((u) =>
							typeof u.target === 'string' ? u.target : `${u.target.id}:${u.target.revision}`
						)
						.sort()
						.join(',')}`
				}),
			(refreshIds) =>
				ctx.query
					.customer_notices({
						name: 'row',
						where: { id: { in: refreshIds } },
						limit: refreshIds.length + 1
					})
					.pipe(Effect.map((page) => page.rows))
		);
	}
});
