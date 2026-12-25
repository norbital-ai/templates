import { Effect } from 'effect';
import type { InstanceId, SyncCtx } from '@norbital-ai/fuselage';
import { checked } from './order-source.js';
import { columns, SourceRowInvalid, type DatabaseContext } from './polling.js';
import { sourceKeys, type SourceProjection } from './sql.js';

const PAGE = 999;
type PreservedModel =
	'parties' | 'products' | 'brands' | 'warehouses' | 'settlements' | 'packagings';
type Context = DatabaseContext & Pick<SyncCtx<'kingdee'>, 'query'>;
/** Which of `keys` Kingdee still holds. */
const presentKeys = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	projection: SourceProjection,
	keys: readonly string[]
) {
	const found = keys.length === 0 ? [] : yield* sourceKeys(ctx, projection, keys);
	return yield* checked(() => {
		const requested = new Set(keys);
		const present = new Set<string>();
		for (const row of found) {
			const key = columns(row).text('__key');
			if (!requested.has(key) || present.has(key))
				throw new SourceRowInvalid({
					column: '__key',
					reason: 'The source existence check returned an unexpected or duplicate key'
				});
			present.add(key);
		}
		return present;
	});
});
/** A completed source listing verifies absence again before retaining a local master as inactive. */
export const preserveSource = ({
	model,
	instance,
	projection,
	ctx
}: {
	readonly model: PreservedModel;
	readonly instance: InstanceId<'kingdee'>;
	readonly projection: SourceProjection;
	readonly ctx: Context;
}) =>
	Effect.fnUntraced(function* (after: string) {
		const page = {
			where: { source: { eq: instance }, external_code: { gt: after } },
			order_by: 'external_code',
			limit: PAGE
		} as const;
		const local =
			model === 'parties'
				? yield* ctx.query.parties({ name: 'default', ...page })
				: model === 'products'
					? yield* ctx.query.products({ name: 'row', ...page })
					: model === 'brands'
						? yield* ctx.query.brands({ name: 'row', ...page })
						: model === 'warehouses'
							? yield* ctx.query.warehouses({ name: 'row', ...page })
							: model === 'settlements'
								? yield* ctx.query.settlements({ name: 'default', ...page })
								: yield* ctx.query.packagings({ name: 'default', ...page });
		const keys = local.rows.map((row) => row.external_code);
		const present = yield* presentKeys(ctx, projection, keys);
		return {
			// The key also lets the engine adopt a retained local row whose id map was not populated yet.
			rows: local.rows
				.filter((row) => row.active && !present.has(row.external_code))
				.map((row) => ({
					$id: row.external_code,
					external_code: row.external_code,
					active: false as const
				})),
			after: local.rows.at(-1)?.external_code ?? after,
			more: local.rows.length === PAGE
		};
	});
