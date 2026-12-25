import { Effect } from 'effect';
import { sync } from '@norbital-ai/fuselage';
import { creditWriter } from '../../../integration/kingdee/credit-limit-write.js';
import { readCreditReleaseSource } from '../../../integration/kingdee/credit-release-source.js';
import { fromSource } from '../../../integration/kingdee/polling.js';

/**
 * A release once approved: its DO is audited, and where that was agreed its customer's limit is raised to fit, in one
 * Kingdee transaction. Kingdee checks first whether the DO is already audited and whether this release ID was already
 * logged in `t_Log`, so retries change nothing more and an un-audit before readback cannot apply one approval twice.
 */
export default sync('credit_releases', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	read: function* ({ cursor, instance }, ctx) {
		return fromSource(yield* readCreditReleaseSource(instance, cursor, ctx), instance);
	},
	write: function* (changes, ctx) {
		const asked = new Set(
			changes.flatMap(({ op, row, changed, instance }) =>
				op === 'update' &&
				row.source === instance &&
				(changed.includes('approval_status') || changed.includes('audit_asked_at'))
					? [row.id]
					: []
			)
		);
		if (asked.size === 0 || ctx.configuration.directWriteCreditLimit !== true)
			return changes.map(() => null);
		// as they stand now: one its approvers have yet to decide, or that has closed since, goes nowhere
		const { credit_releases } = yield* ctx.query({
			credit_releases: {
				where: {
					party: { in: [...new Set(changes.map(({ row }) => row.party))] },
					approval_status: { eq: 'approved' },
					source_status: { eq: 'blocked' }
				},
				fields: [
					'external_code',
					'delivery_fid',
					'bill_number',
					'approved_content_hash',
					'raise_from',
					'raise_to'
				],
				party: { fields: ['external_code'] },
				limit: 5000
			}
		});
		const approved = credit_releases.rows.flatMap((row) =>
			row.$approval || !row.party
				? []
				: [
						{
							id: row.id,
							$id: row.external_code,
							fid: row.delivery_fid,
							bill: row.bill_number,
							customer: row.party.external_code,
							contents: row.approved_content_hash ?? '',
							raise:
								row.raise_from !== null && row.raise_to !== null
									? { raise_from: row.raise_from, raise_to: row.raise_to }
									: null
						}
					]
		);
		const release = yield* creditWriter(ctx);
		return yield* Effect.forEach(changes, ({ row: { id } }) => {
			const delivery = asked.has(id) ? approved.find((one) => one.id === id) : undefined;
			if (!delivery) return Effect.succeed(null);
			return release(
				delivery,
				approved.filter(({ customer }) => customer === delivery.customer)
			).pipe(
				Effect.map((done) =>
					done._tag === 'audited' ? { id, $id: delivery.$id } : { id, failed: done.failed }
				),
				// one refused is that release's alone, and the others of its batch stand
				Effect.catchTag('FacilityFailure', (cause) =>
					cause.kind === 'invalid'
						? Effect.succeed({ id, failed: { kind: cause.kind, message: cause.message } })
						: Effect.fail(cause)
				)
			);
		});
	}
});
