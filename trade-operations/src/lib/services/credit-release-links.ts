import { Context, Effect, Layer, Schema } from 'effect';
import { id_of, type BodyError, type EffectCtx, type Id, type Row } from '@norbital-ai/fuselage';

const isOrderId = Schema.is(id_of('orders'));

export type ReleaseLinkTarget = Pick<Row<'credit_releases'>, 'id' | 'deliveries'>;
export type OrderLinkPair = {
	readonly release: Id<'credit_releases'>;
	readonly order: Id<'orders'>;
};

/** Pure kernel: returns the missing `(release, order)` join rows to insert for a batch of credit releases. */
export function missingCreditReleaseLinks(
	releases: readonly ReleaseLinkTarget[],
	existing: readonly OrderLinkPair[]
): readonly OrderLinkPair[] {
	const seen = new Set(existing.map((row) => `${row.release}:${row.order}`));
	const missing: OrderLinkPair[] = [];
	for (const release of releases) {
		for (const delivery of release.deliveries) {
			if (delivery.order === null || !isOrderId(delivery.order)) continue;
			const key = `${release.id}:${delivery.order}`;
			if (seen.has(key)) continue;
			seen.add(key);
			missing.push({ release: release.id, order: delivery.order });
		}
	}
	return missing;
}

export type CreditReleaseLinksCtx = Pick<EffectCtx<'credit_releases'>, 'query' | 'create'>;

export interface CreditReleaseLinksServiceShape {
	readonly syncLinks: (
		releases: readonly ReleaseLinkTarget[]
	) => Effect.Effect<readonly OrderLinkPair[], BodyError>;
}

export class CreditReleaseLinksService extends Context.Service<
	CreditReleaseLinksService,
	CreditReleaseLinksServiceShape
>()('trade/CreditReleaseLinksService') {}

export const CreditReleaseLinksServiceLive = (ctx: CreditReleaseLinksCtx) =>
	Layer.succeed(CreditReleaseLinksService, {
		syncLinks: Effect.fnUntraced(function* (releases: readonly ReleaseLinkTarget[]) {
			if (releases.length === 0) return [];
			const ids = [...new Set(releases.map(({ id }) => id))];
			const existing = yield* ctx.query.credit_release_orders({
				name: 'row',
				where: { release: { in: ids } },
				limit: 10_000
			});
			const missing = missingCreditReleaseLinks(releases, existing.rows);
			if (missing.length > 0) yield* ctx.create.credit_release_orders(missing);
			return missing;
		})
	});

/** Runs a `CreditReleaseLinksService` program against a model `effect` context. */
export const withCreditReleaseLinks = <A, E>(
	ctx: CreditReleaseLinksCtx,
	program: Effect.Effect<A, E, CreditReleaseLinksService>
) => Effect.provide(program, CreditReleaseLinksServiceLive(ctx));
