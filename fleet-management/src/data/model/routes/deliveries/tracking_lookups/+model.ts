import { model } from '@norbital-ai/fuselage';

/**
 * A public visitor's tracking lookup: the visitor files the token they hold, the create transform names the one
 * delivery it matches, and the visitor reads back only their own lookups. Visitors never read deliveries, routes or
 * vehicles themselves, so no one can list them; a lookup's `tracking` output is the whole public projection.
 */
export default model('tracking_lookups', {
	description:
		"A public visitor's tracking-token lookup naming the one delivery it matched; each visitor reads only their own.",
	icon: 'lucide:package-search',
	record_label: 'record.token',
	fields: {
		token: { kind: 'text' },
		visitor: { kind: 'ref', to: 'sys_user', default: { var: 'actor.id' }, on_delete: 'cascade' },
		// null when no delivery carries the token
		delivery: { kind: 'ref', to: 'deliveries', optional: true, on_delete: 'cascade' }
	},
	outputs: {
		default: 'all',
		tracking: {
			fields: ['token', 'delivery'],
			delivery: {
				fields: [
					'delivery_number',
					'consignee_name',
					'address',
					'cargo_summary',
					'ordered_qty',
					'delivered_qty',
					'status',
					'recipient_name',
					'pod_captured_at',
					'pod_verification_status',
					'route_id'
				],
				route_id: {
					fields: ['eta_minutes', 'vehicle_id'],
					vehicle_id: { fields: ['registration_no'] }
				}
			}
		}
	},
	create: {
		fields: ['token'],
		transform: function* (changes, ctx) {
			const tokens = [
				...new Set(changes.map((c) => c.after.token.trim()).filter((token) => token !== ''))
			];
			const matched =
				tokens.length === 0
					? []
					: (yield* ctx.query({
							deliveries: {
								where: { tracking_token: { in: tokens } },
								fields: ['tracking_token'],
								limit: tokens.length
							}
						})).deliveries.rows;
			const byToken = new Map(matched.map((row) => [row.tracking_token, row.id]));
			return changes.map((c) => {
				const token = c.after.token.trim();
				return { ...c.set, token, delivery: byToken.get(token) ?? null };
			});
		}
	}
});
