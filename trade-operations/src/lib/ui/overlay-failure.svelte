<script lang="ts">
	// A drawer, sheet or dialog loads when it opens; one that cannot load says so in its place, and closing lets it go.
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Dialog, EmptyState } from '@norbital-ai/ui';

	let {
		ctx,
		title,
		failure,
		on_close
	}: {
		ctx: PageContext;
		/** What was being opened. */
		title: string;
		/** Why it did not load. */
		failure: unknown;
		on_close: () => void;
	} = $props();
</script>

<Dialog.Root
	open
	on_open_change={(open) => {
		if (!open) on_close();
	}}
>
	<Dialog.Content>
		<Dialog.Title>{title}</Dialog.Title>
		<EmptyState
			tone="danger"
			title={ctx.t('component.overlay_failed')}
			hint={failure instanceof Error ? failure.message : String(failure)}
		/>
	</Dialog.Content>
</Dialog.Root>
