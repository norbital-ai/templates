import { confirm_action } from '@norbital-ai/ui';
import { fork } from '@norbital-ai/ui/effect';
import { Effect } from 'effect';

/** Goes on once the viewer agrees to the question; at once where there is none to ask. */
export const asked = (question: Parameters<typeof confirm_action>[0] | null, go: () => void) =>
	fork(
		(question === null ? Effect.succeed(true) : confirm_action(question)).pipe(
			Effect.map((agreed) => {
				if (agreed) go();
			})
		)
	);
