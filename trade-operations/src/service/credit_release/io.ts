// Thin `ctx`-bound Effect service keeping `credit_release_orders` links synced with `credit_releases.deliveries`.
import { Context, Effect, Layer } from 'effect';
import type { BodyError, EffectCtx } from '@norbital-ai/fuselage';
import {
	missingCreditReleaseLinks,
	type OrderLinkPair,
	type ReleaseLinkTarget
} from './+service.js';

export type { OrderLinkPair, ReleaseLinkTarget };

type CreateCtx = EffectCtx<'credit_releases', 'create'>;
export type CreditReleaseLinksCtx = {
	readonly query: Pick<CreateCtx['query'], 'credit_release_orders'>;
	readonly create: Pick<CreateCtx['create'], 'credit_release_orders'>;
};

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
