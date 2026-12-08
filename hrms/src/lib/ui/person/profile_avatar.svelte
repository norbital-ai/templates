<script lang="ts">
	/** A person's avatar: their enrolled face photo (`profilePhoto`), else their initials. */
	import type { FileRef } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Frame } from '@norbital-ai/ui/layout';
	import { nameInitials } from './profile_photo.js';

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
</script>

<Frame
	as="span"
	ratio="square"
	class="{SIZES[
		size
	]} shrink-0 overflow-hidden rounded-full border bg-muted font-medium text-muted-foreground"
>
	{#if photo !== null}
		<img src={ctx.file_url(photo, { preview: 64 })} alt={name} class="size-full object-cover" />
	{:else}
		<span aria-label={name}>{nameInitials(name)}</span>
	{/if}
</Frame>
