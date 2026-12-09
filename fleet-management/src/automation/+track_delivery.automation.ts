import { automation } from '@norbital-ai/fuselage';

/**
 * The public tracking page's one question: the delivery that carries a token, as far as its consignee may know it. A
 * visitor holds no read; they learn what `output` names and nothing else, and a token no delivery carries answers `null`.
 */
export default automation({
	description: 'Tells a customer which delivery their tracking token names and where it stands.',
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
					/** Minutes to arrival, until it is delivered. */
					eta_minutes: { kind: 'int', optional: true },
					vehicle: { kind: 'text', optional: true },
					/** The proof of delivery, once there is one. */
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
	run: function* (input, ctx) {
		const token = input.token.trim();
		if (token === '') return { delivery: null };
		const { deliveries } = yield* ctx.query({
			deliveries: {
				output: 'tracking',
				where: { tracking_token: { eq: token } },
				route_id: {
					fields: ['eta_minutes', 'vehicle_id'],
					vehicle_id: { fields: ['registration_no'] }
				},
				limit: 1
			}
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
				eta_minutes: found.status === 'delivered' ? null : (found.route_id?.eta_minutes ?? null),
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
