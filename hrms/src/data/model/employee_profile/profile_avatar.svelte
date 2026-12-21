<script lang="ts">
	/** A person's avatar: their enrolled face photo (`profilePhoto`), else their initials. */
	import type { FileRef } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { initials } from '@norbital-ai/ui';
	import { Frame } from '@norbital-ai/ui/layout';

	let {
		ctx,
		name,
		photo,
		size = 'sm'
	}: {
		ctx: Pick<PageContext, 'file_url'>;
		name: string;
		photo: FileRef | null;
		/** `sm` in a list row, `md` beside a heading. */
		size?: 'sm' | 'md';
	} = $props();

	const SIZES = { sm: 'size-7 text-micro', md: 'size-9 text-xs' } as const;
	const photoUrl = $derived(photo !== null ? ctx.file_url(photo, { preview: 64 }) : null);
	let failedUrl = $state<string | null>(null);
</script>

<Frame
	as="span"
	ratio="square"
	class="{SIZES[
		size
	]} shrink-0 overflow-hidden rounded-full border bg-muted font-medium text-muted-foreground"
>
	{#if photoUrl !== null && failedUrl !== photoUrl}
		<img
			src={photoUrl}
			alt={name}
			class="size-full object-cover"
			onerror={() => {
				failedUrl = photoUrl;
			}}
		/>
	{:else}
		<span aria-label={name}>{initials(name)}</span>
	{/if}
</Frame>
