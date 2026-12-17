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
		query: () =>
			Effect.succeed({ sys_integration: { rows: [] }, orders: { rows: [], count: 0, max: null } }),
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
const undated = (account: string) => ({
	protocol: 'kingdee-open-stock-v3',
	account,
	warehouseDigest: 'digest',
	fingerprint: 'B'.repeat(64)
});

it.effect(
	'a bookmark from before delivery dates is read again in full, for its own ledger only',
	() =>
		Effect.gen(function* () {
			const { page, prior } = yield* read(undated(ACCOUNT));
			// nothing is compared with the undated snapshot, so every open line comes back
			expect(prior).toEqual(['']);
			expect(page.cursor).toMatchObject({ protocol: 'kingdee-open-stock-v4', account: ACCOUNT });
			expect(yield* Effect.flip(read(undated('another-ledger')))).toMatchObject({
				_tag: 'SourceRowInvalid',
				column: '$cursor'
			});
		})
);
