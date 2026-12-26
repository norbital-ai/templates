<script lang="ts">
	import { Dialog, Image } from '@norbital-ai/ui';
	let { photo = $bindable() }: { photo: { name: string; url: string } | null } = $props();
</script>

<Dialog.Root open={photo !== null} on_open_change={(next: boolean) => !next && (photo = null)}>
	<Dialog.Content class="max-w-5xl">
		{#if photo}
			<Dialog.Header><Dialog.Title>{photo.name}</Dialog.Title></Dialog.Header>
			<Image
				src={photo.url}
				alt={photo.name}
				class="min-h-48 w-full rounded-md"
				image_class="w-full object-contain"
				style="max-height: 75dvh"
			/>
		{/if}
	</Dialog.Content>
</Dialog.Root>
