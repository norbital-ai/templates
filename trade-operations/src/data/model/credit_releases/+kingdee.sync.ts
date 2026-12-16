import { BigDecimal } from 'effect';
import { sync } from '@norbital-ai/fuselage';
import { kingdeeCreditPolicyOf } from '../../../integration/kingdee/configuration.js';
import {
	acknowledged,
	applyTempCreditBump,
	writeCustomerCreditLimit
} from '../../../integration/kingdee/credit-limit-write.js';
import { readCreditReleaseSource } from '../../../integration/kingdee/credit-release-source.js';
import { fromSource } from '../../../integration/kingdee/polling.js';
import { fixedDecimal } from '../../../lib/purchase-listing.js';

export default sync('credit_releases', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '5min',
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return fromSource(
			yield* readCreditReleaseSource(instance, cursor, ctx, local_unchanged),
			instance
		);
	},
	write: function* (changes, ctx) {
		const eligible = changes.filter(
			({ op, row, changed, instance }) =>
				op === 'update' &&
				row.source === instance &&
				row.approval_status === 'approved' &&
				row.source_status === 'blocked' &&
				changed.some(
					(field) =>
						field === 'approval_status' ||
						field === 'route' ||
						field === 'proposed_limit' ||
						field === 'temp_bump_amount' ||
						field === 'temp_bump_days'
				)
		);
		if (eligible.length === 0) return changes.map(() => null);

		// Batch-load live rows, parties, and concurrently active approved one-time bumps before looping.
		const rowIds = [...new Set(eligible.map((c) => c.row.id))];
		const { credit_releases: liveRows } = yield* ctx.query({
			credit_releases: {
				where: { id: { in: rowIds } },
				fields: [
					'external_code',
					'party',
					'source_status',
					'approval_status',
					'route',
					'proposed_limit',
					'credit_limit',
					'credit_days',
					'temp_bump_amount',
					'temp_bump_days',
					'temp_bump_status'
				],
				limit: rowIds.length
			}
		});
		const liveById = new Map(liveRows.rows.map((r) => [r.id, r]));
		const partyIds = [...new Set(liveRows.rows.map((r) => r.party))];
		const instances = [...new Set(eligible.map((c) => c.instance))];
		const { parties: partyRows, credit_releases: waveRows } =
			partyIds.length > 0
				? yield* ctx.query({
						parties: {
							where: { id: { in: partyIds } },
							fields: ['external_code', 'kind', 'currency'],
							limit: partyIds.length
						},
						// the wave: each party's other approved one-time bumps still blocked or active, filtered here
						// so closed history never crowds them out
						credit_releases: {
							where: {
								source: { in: instances },
								party: { in: partyIds },
								approval_status: { eq: 'approved' },
								route: { eq: 'one_time' },
								temp_bump_status: { ne: 'restored' },
								or: [
									{ id: { in: rowIds } },
									{ source_status: { eq: 'blocked' } },
									{ temp_bump_status: { eq: 'active' } }
								]
							},
							fields: [
								'source',
								'party',
								'source_status',
								'credit_limit',
								'credit_days',
								'temp_bump_amount',
								'temp_bump_days',
								'temp_bump_status'
							],
							limit: 5000
						}
					})
				: { parties: { rows: [] }, credit_releases: { rows: [] } };
		const partyById = new Map(partyRows.rows.map((p) => [p.id, p]));

		const acks = [];
		for (const { op, row, changed, instance } of changes) {
			if (
				op !== 'update' ||
				row.source !== instance ||
				row.approval_status !== 'approved' ||
				row.source_status !== 'blocked' ||
				!changed.some(
					(field) =>
						field === 'approval_status' ||
						field === 'route' ||
						field === 'proposed_limit' ||
						field === 'temp_bump_amount' ||
						field === 'temp_bump_days'
				)
			) {
				acks.push(null);
				continue;
			}
			const live = liveById.get(row.id);
			if (
				!live ||
				live.$approval ||
				live.source_status !== 'blocked' ||
				live.approval_status !== 'approved'
			) {
				acks.push(null);
				continue;
			}
			const party = partyById.get(live.party);
			if (!party || party.kind === 'supplier' || party.currency !== 'CNY') {
				acks.push(null);
				continue;
			}
			if (live.route === 'permanent' && live.proposed_limit != null) {
				acks.push(
					yield* acknowledged(
						row.id,
						live.external_code,
						writeCustomerCreditLimit(
							{ partyCode: party.external_code, limit: live.proposed_limit, raiseOnly: true },
							ctx
						)
					)
				);
				continue;
			}
			if (
				live.route === 'one_time' &&
				kingdeeCreditPolicyOf(ctx.configuration.creditPolicy) !== null &&
				live.temp_bump_status !== 'restored' &&
				(live.temp_bump_amount != null || live.temp_bump_days != null)
			) {
				// one its approvers have yet to decide raises nothing
				const activeWave = waveRows.rows.filter(
					(r) =>
						!r.$approval &&
						r.source === instance &&
						r.party === live.party &&
						(r.id === live.id || r.source_status === 'blocked' || r.temp_bump_status === 'active')
				);
				let baseLimit: BigDecimal.BigDecimal | null = null;
				let totalBump = BigDecimal.fromBigInt(0n);
				let hasBumpAmount = false;
				let baseDays: number | null = null;
				let maxBumpDays: number | null = null;
				for (const entry of activeWave) {
					if (entry.credit_limit != null) {
						const val = BigDecimal.fromStringUnsafe(entry.credit_limit);
						if (baseLimit === null || BigDecimal.isLessThan(val, baseLimit)) baseLimit = val;
					}
					if (entry.temp_bump_amount != null) {
						const amt = BigDecimal.fromStringUnsafe(entry.temp_bump_amount);
						if (BigDecimal.isPositive(amt)) {
							totalBump = BigDecimal.sum(totalBump, amt);
							hasBumpAmount = true;
						}
					}
					if (entry.credit_days != null) {
						if (baseDays === null || entry.credit_days < baseDays) baseDays = entry.credit_days;
					}
					if (entry.temp_bump_days != null && entry.temp_bump_days > 0) {
						if (maxBumpDays === null || entry.temp_bump_days > maxBumpDays)
							maxBumpDays = entry.temp_bump_days;
					}
				}
				const written = applyTempCreditBump(
					{
						partyCode: party.external_code,
						baseLimit: baseLimit !== null ? fixedDecimal(baseLimit, 2) : live.credit_limit,
						bumpAmount: hasBumpAmount ? fixedDecimal(totalBump, 2) : live.temp_bump_amount,
						baseDays: baseDays ?? live.credit_days,
						bumpDays: maxBumpDays ?? live.temp_bump_days
					},
					ctx
				);
				acks.push(yield* acknowledged(row.id, live.external_code, written));
				continue;
			}
			acks.push(null);
		}
		return acks;
	}
});
