import type { InstanceId, Json } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import { readStockCommitments } from '../src/integration/kingdee/stock-commitments.js';

const ACCOUNT = '11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222';
const instance = Schema.decodeUnknownSync(
	Schema.declare<InstanceId<'kingdee'>>(
		(input): input is InstanceId<'kingdee'> => typeof input === 'string'
	)
)('kingdee');
type Ctx = Parameters<typeof readStockCommitments>[2];
const decodeCtx = Schema.decodeUnknownSync(
	Schema.declare<Ctx>((input): input is Ctx => typeof input === 'object' && input !== null)
);
const read = (cursor: Json) => {
	const prior: string[] = [];
	const ctx = decodeCtx({
		configuration: { branchNo: '0', baseCurrency: 'CNY', stockAvailabilityAccount: ACCOUNT },
		query: {
			sys_integration: () => Effect.succeed({ rows: [] }),
			orders: () => Effect.succeed({ rows: [], count: 0, max: null })
		},
		request: (op: { readonly arguments: { readonly prior: string } }) => {
			prior.push(op.arguments.prior);
			return Effect.succeed({
				rows: [
					{
						fingerprint: 'A'.repeat(64),
						oversized: false,
						entries: '[]',
						observed_at: '2026-10-10T01:00:00.000Z'
					}
				]
			});
		}
	});
	return readStockCommitments(instance, cursor, ctx, true).pipe(
		Effect.map((page) => ({ page, prior }))
	);
};
const earlier = {
	protocol: 'kingdee-open-stock-v3',
	account: ACCOUNT,
	warehouseDigest: 'digest',
	fingerprint: 'B'.repeat(64)
};

it.effect(
	'a bookmark of an earlier release is refused until the feed is reset, then read in full',
	() =>
		Effect.gen(function* () {
			expect(yield* Effect.flip(read(earlier))).toMatchObject({
				_tag: 'SourceRowInvalid',
				column: '$cursor'
			});
			const { page, prior } = yield* read(null);
			// nothing is compared with an earlier snapshot, so every open line comes back
			expect(prior).toEqual(['']);
			expect(page.cursor).toMatchObject({ protocol: 'kingdee-open-stock-v4', account: ACCOUNT });
		})
);

it.effect(
	'an order archived here counts still while Kingdee holds it open, as one of its own',
	() =>
		Effect.gen(function* () {
			const held = (fid: string, archived: boolean) => ({
				id: `order-${fid}`,
				kingdee: { fid },
				warehouse: 'west',
				direction: 'sales',
				archived
			});
			const line = (fid: string) => ({
				branch: '0',
				fid,
				reference: `SO-${fid}`,
				direction: 'out',
				item: '301',
				unit: 'kg',
				delivery_on: '2026-10-20',
				quantity: '5.000'
			});
			const ctx = decodeCtx({
				configuration: { branchNo: '0', baseCurrency: 'CNY', stockAvailabilityAccount: ACCOUNT },
				query: {
					sys_integration: () => Effect.succeed({ rows: [] }),
					orders: (
						_asked: unknown,
						each?: (batch: readonly ReturnType<typeof held>[]) => Generator<never, void>
					) =>
						each
							? Effect.gen(() => each([held('1', false), held('2', true)]))
							: Effect.succeed({ rows: [], count: 2, max: null })
				},
				request: () =>
					Effect.succeed({
						rows: [
							{
								fingerprint: 'A'.repeat(64),
								oversized: false,
								entries: JSON.stringify([line('1'), line('2')]),
								observed_at: '2026-10-10T01:00:00.000Z'
							}
						]
					})
			});
			const page = yield* readStockCommitments(instance, null, ctx, false);
			// the pages count an order that is here from its own lines, and one with no order here from this list
			expect(page.rows.flatMap(({ entries }) => entries.flatMap(({ orders }) => orders))).toEqual([
				{ reference: 'SO-1', order_id: 'order-1', delivery_on: '2026-10-20', quantity: '5.000' },
				{ reference: 'SO-2', order_id: null, delivery_on: '2026-10-20', quantity: '5.000' }
			]);
		})
);
