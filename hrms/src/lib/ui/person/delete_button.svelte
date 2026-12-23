<script lang="ts">
	/** Deletes the record a screen shows, after asking, and leaves the screen. */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { ActFailure, ProtocolFailed } from '@norbital-ai/fuselage/errors';
	import { Button, use_act } from '@norbital-ai/ui';
	import type { Effect } from 'effect';
	import { asked } from '../asked.js';

	let {
		ctx,
		label,
		title,
		body,
		act
	}: {
		ctx: PageContext;
		label: string;
		title: string;
		body: string;
		/** The delete, as one act. */
		act: () => Effect.Effect<{ readonly kind: string }, ActFailure | ProtocolFailed>;
	} = $props();
	const deletion = use_act(ctx);
	const remove = () =>
		asked({ title, body, confirm_label: label, destructive: true }, () =>
			deletion.run(act(), {
				then: (outcome) => {
					if (outcome.kind === 'committed') history.back();
				}
			})
		);
</script>

<Button variant="destructive" disabled={deletion.pending} onclick={remove}>{label}</Button>
