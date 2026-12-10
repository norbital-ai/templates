<script lang="ts" module>
	/** The face models' load as a person sees it: their real download progress, or why they did not start. */
	export type ModelStatus =
		| { readonly _tag: 'loading'; readonly progress: number | null }
		| { readonly _tag: 'failed'; readonly message: string };
</script>

<script lang="ts">
	/**
	 * The one loading state for face recognition, shared by the kiosk card and the enrollment sheet: a determinate bar
	 * from the model download's bytes and one short line, or the failure and a retry. It fills the slot its caller
	 * reserves, so the ready state replaces it without moving anything.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Icon, Progress } from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';

	let { ctx, status, onretry }: { ctx: PageContext; status: ModelStatus; onretry: () => void } =
		$props();

	const percent = $derived(
		status._tag === 'loading' ? Math.round((status.progress ?? 0) * 100) : 0
	);
	const caption = $derived(
		status._tag !== 'loading' || status.progress === null
			? ctx.t('face.preparing_model')
			: status.progress < 1
				? ctx.t('face.preparing_model_percent', { percent })
				: ctx.t('face.starting_model')
	);
</script>

{#if status._tag === 'loading'}
	<Stack gap="sm" class="w-full" role="status" aria-live="polite">
		<Progress value={percent} max={100} aria-label={caption} />
		<p class="text-sm text-muted-foreground tabular-nums">{caption}</p>
	</Stack>
{:else}
	<Stack gap="sm" class="w-full" role="alert">
		<Stack gap="none">
			<p class="text-sm font-medium text-destructive">{ctx.t('face.model_failed')}</p>
			<p class="text-xs break-words text-muted-foreground">{status.message}</p>
		</Stack>
		<Button variant="secondary" class="h-11 w-full" onclick={onretry}>
			<Icon name="lucide:refresh-cw" class="size-4" />
			{ctx.t('kiosk.retry')}
		</Button>
	</Stack>
{/if}
