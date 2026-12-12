import type { PageContext } from '@norbital-ai/fuselage/page';
import { confirm_action, notify_outcome, toast } from '@norbital-ai/ui';
import { Effect } from 'effect';

/**
 * One save from a click: asks first when it reaches a paid period, shows its outcome or its failure, and answers
 * whether it committed.
 */
export const saved = (
	ctx: PageContext,
	question: Parameters<typeof confirm_action>[0] | null,
	act: () => Effect.Effect<Parameters<typeof notify_outcome>[1], unknown>
): Effect.Effect<boolean> =>
	(question ? confirm_action(question) : Effect.succeed(true)).pipe(
		Effect.flatMap((proceed) =>
			proceed
				? act().pipe(
						Effect.map((outcome) => {
							notify_outcome(ctx, outcome);
							return outcome.kind === 'committed';
						})
					)
				: Effect.succeed(false)
		),
		Effect.catch((error) =>
			Effect.sync(() => {
				toast.error(error instanceof Error ? error.message : ctx.t('component.error'));
				return false;
			})
		)
	);
