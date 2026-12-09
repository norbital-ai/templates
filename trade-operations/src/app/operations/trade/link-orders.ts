import { Effect } from 'effect';
import type { ActFailure, ProtocolFailed } from '@norbital-ai/fuselage/errors';

/**
 * Links drafts to Kingdee in one act. A refused act links none of them, so each is then linked alone: the ready ones
 * go, and the rest are answered with why.
 */
export const linkDrafts = <Draft, Linked>(
	drafts: readonly Draft[],
	link: (drafts: readonly Draft[]) => Effect.Effect<Linked, ActFailure | ProtocolFailed>
) =>
	link(drafts).pipe(
		Effect.map((linked) => ({ linked, unlinked: [] })),
		Effect.catchTag(['ActRefused', 'ActConflict'], () =>
			Effect.map(
				Effect.partition(drafts, (draft) =>
					Effect.mapError(link([draft]), (failure) => ({ draft, failure }))
				),
				([linked, unlinked]) => ({ linked: linked[0], unlinked })
			)
		)
	);
