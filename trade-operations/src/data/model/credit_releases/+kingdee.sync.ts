import { Effect } from 'effect';
import { sync } from '@norbital-ai/fuselage';
import {
	acknowledged,
	writeCustomerCreditLimit
} from '../../../integration/kingdee/credit-limit-write.js';
import { readCreditReleaseSource } from '../../../integration/kingdee/credit-release-source.js';
import { auditDelivery } from '../../../integration/kingdee/delivery-audit.js';
import { fromSource } from '../../../integration/kingdee/polling.js';

/**
 * A release once approved: a permanent one raises the customer's limit, a one-time one leaves it alone, and either way
 * that one DO is audited. Each step first looks whether it is done, so sending a release again changes nothing more.
 */
export default sync('credit_releases', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '5min',
	read: function* ({ cursor, instance }, ctx) {
		return fromSource(yield* readCreditReleaseSource(instance, cursor, ctx), instance);
	},
	write: function* (changes, ctx) {
		const asked = changes.flatMap(({ op, row, changed, instance }) =>
			op === 'update' &&
			row.source === instance &&
			(changed.includes('approval_status') || changed.includes('audit_asked_at'))
				? [row.id]
				: []
		);
		if (asked.length === 0 || ctx.configuration.directWriteCreditLimit !== true)
			return changes.map(() => null);
		// as it stands now: one its approvers have yet to decide, or that has closed since, goes nowhere
		const { credit_releases } = yield* ctx.query({
			credit_releases: {
				where: {
					id: { in: asked },
					approval_status: { eq: 'approved' },
					source_status: { eq: 'blocked' }
				},
				fields: ['external_code', 'delivery_fid', 'source_oper_date', 'route', 'proposed_limit'],
				party: { fields: ['external_code'] },
				limit: asked.length
			}
		});
		const standing = new Map(credit_releases.rows.map((row) => [row.id, row]));
		return yield* Effect.forEach(changes, ({ row: { id } }) => {
			const release = standing.get(id);
			if (!release || release.$approval || !release.party || !release.source_oper_date)
				return Effect.succeed(null);
			const raised =
				release.route === 'permanent' && release.proposed_limit !== null
					? Effect.asVoid(
							writeCustomerCreditLimit(
								{
									partyCode: release.party.external_code,
									limit: release.proposed_limit,
									raiseOnly: true
								},
								ctx
							)
						)
					: Effect.void;
			return acknowledged(
				id,
				release.external_code,
				Effect.andThen(
					raised,
					auditDelivery({ fid: release.delivery_fid, seen: release.source_oper_date }, ctx)
				)
			);
		});
	}
});
