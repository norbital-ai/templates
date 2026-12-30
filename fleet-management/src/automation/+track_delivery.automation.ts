import { automation } from '@norbital-ai/fuselage';

export default automation({
	description: 'automations.track_delivery.description',
	mode: 'call',
	agent: 'never',
	input: { token: { kind: 'text' } },
	output: {
		kind: 'object',
		fields: {
			delivery: {
				kind: 'object',
				optional: true,
				fields: {
					delivery_number: { kind: 'text', optional: true },
					consignee_name: { kind: 'text' },
					address: { kind: 'text' },
					cargo_summary: { kind: 'text', optional: true },
					ordered_qty: { kind: 'decimal', scale: 2 },
					delivered_qty: { kind: 'decimal', scale: 2, optional: true },
					status: {
						kind: 'enum',
						values: ['pending', 'en_route', 'arrived', 'delivered', 'partial', 'failed']
					},
					eta_minutes: { kind: 'int', optional: true },
					vehicle: { kind: 'text', optional: true },
					pod: {
						kind: 'object',
						optional: true,
						fields: {
							captured_at: { kind: 'instant' },
							recipient_name: { kind: 'text', optional: true },
							verification: {
								kind: 'enum',
								values: [
									'pending',
									'verified',
									'off_site',
									'unsigned',
									'quantity_mismatch',
									'duplicate_photo'
								]
							}
						}
					}
				}
			}
		}
	},
	policies: ['delivery_tracking'],
	starters: ['fleet_tracking'],
	run: function* (input, ctx) {
		const token = input.token.trim();
		if (token === '') return { delivery: null };
		const deliveries = yield* ctx.query.deliveries({
			name: 'tracking',
			where: { tracking_token: { eq: token } },
			limit: 1
		});
		const [found] = deliveries.rows;
		if (found === undefined) return { delivery: null };
		return {
			delivery: {
				delivery_number: found.delivery_number,
				consignee_name: found.consignee_name,
				address: found.address,
				cargo_summary: found.cargo_summary,
				ordered_qty: found.ordered_qty,
				delivered_qty: found.delivered_qty,
				status: found.status,
				eta_minutes:
					found.status === 'delivered' || found.status === 'failed'
						? null
						: (found.eta_minutes ?? found.route_id?.eta_minutes ?? null),
				vehicle: found.route_id?.vehicle_id?.registration_no ?? null,
				pod:
					found.pod_captured_at === null
						? null
						: {
								captured_at: found.pod_captured_at,
								recipient_name: found.recipient_name,
								verification: found.pod_verification_status
							}
			}
		};
	}
});
