import { Effect } from 'effect';
import { sync, type SyncWriteAck } from '@norbital-ai/fuselage';
import {
	approvedHashByFid,
	sortCreditDeliveries
} from '../../../service/credit_release/+service.js';
import {
	creditWriter,
	type ApprovedDelivery,
	type CreditWriteRefusal
} from '../../../integration/kingdee/credit-limit-write.js';
import { readCreditReleaseSource } from '../../../integration/kingdee/credit-release-source.js';
import { fromSource } from '../../../integration/kingdee/polling.js';

/**
 * A customer credit release once approved: every approved blocked DO that fits within the approved limit (or every
 * approved DO for one-time bypass) is audited in Kingdee in deterministic order. Kingdee raises the limit once up to
 * the approved ceiling and checks per-DO `t_Log` tags so retries change nothing more and an un-audit before readback
 * cannot apply one approval twice.
 */
// fuselage-check:allow sync-unchanged -- Kingdee's snapshot is asked first; the workspace only for one that moved, or on the very first read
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
		// Re-read live rows: one its approvers have yet to decide, or that has closed since, goes nowhere.
		const credit_releases = yield* ctx.query.credit_releases({
			name: 'default',
			where: {
				id: { in: [...asked] },
				approval_status: { eq: 'approved' },
				source_status: { eq: 'blocked' }
			},
			limit: asked.size,
			omit: ['source', 'order_links']
		});
		const byId = new Map(
			credit_releases.rows.flatMap((row) =>
				row.$approval || !row.party ? [] : [[row.id, row] as const]
			)
		);
		const release = yield* creditWriter(ctx);
		const acks: (SyncWriteAck<'credit_releases'> | null)[] = [];
		for (const {
			row: { id }
		} of changes) {
			const live = asked.has(id) ? byId.get(id) : undefined;
			if (!live || !live.party) {
				acks.push(null);
				continue;
			}
			const chosen = new Set(live.approved_fids ?? []);
			const approvedHashes = approvedHashByFid(live.approved_hashes);
			const waiting = sortCreditDeliveries(
				live.deliveries.filter(
					(d) =>
						d.status === 'blocked' &&
						approvedHashes.has(d.fid) &&
						(chosen.size === 0 || chosen.has(d.fid))
				)
			);
			if (waiting.length === 0) {
				acks.push({ id, $id: live.external_code });
				continue;
			}
			const raise =
				live.route === 'permanent' && live.raise_from !== null && live.raise_to !== null
					? { raise_from: live.raise_from, raise_to: live.raise_to }
					: null;
			const approvedList: readonly ApprovedDelivery[] = waiting.map((d) => ({
				fid: d.fid,
				contents: approvedHashes.get(d.fid) ?? '',
				raise
			}));
			const customerCode = live.party.external_code;
			let auditedCount = 0;
			const failures: {
				readonly outcome: CreditWriteRefusal;
				readonly failed: Extract<
					SyncWriteAck<'credit_releases'>,
					{ readonly failed: unknown }
				>['failed'];
			}[] = [];
			for (const item of waiting) {
				const done = yield* release(
					{
						id: live.id,
						fid: item.fid,
						bill: item.bill_number,
						customer: customerCode,
						contents: approvedHashes.get(item.fid) ?? '',
						raise
					},
					approvedList
				).pipe(
					// one refused DO is recorded without aborting the other DOs in this customer release
					Effect.catchTag('FacilityFailure', (cause) =>
						cause.kind === 'invalid'
							? Effect.succeed({
									_tag: 'refused' as const,
									outcome: 'denied' as const,
									failed: { kind: 'invalid' as const, message: cause.message }
								})
							: Effect.fail(cause)
					)
				);
				if (done._tag === 'audited') auditedCount += 1;
				else failures.push({ outcome: done.outcome, failed: done.failed });
			}
			// If at least one DO was audited and remaining failures were solely cap overflow (`more_needed`),
			// the release succeeded within its approved slots; overflow DOs open the next cycle on readback.
			const hardFailures =
				auditedCount > 0 ? failures.filter(({ outcome }) => outcome !== 'more_needed') : failures;
			if (hardFailures.length === 0) {
				acks.push({ id, $id: live.external_code });
			} else if (hardFailures.length === 1 && hardFailures[0]) {
				acks.push({ id, failed: hardFailures[0].failed });
			} else {
				acks.push({
					id,
					failed: {
						kind: 'invalid',
						message: hardFailures.map(({ failed }) => failed.message).join(' · ')
					}
				});
			}
		}
		return acks;
	}
});
