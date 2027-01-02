<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { create_viewport, watch } from '@norbital-ai/ui/behaviors';
	import { Button, Dialog, Icon, Image } from '@norbital-ai/ui';
	import { Cluster, Stack } from '@norbital-ai/ui/layout';

	let {
		ctx,
		photo = $bindable()
	}: {
		ctx: PageContext;
		photo: { name: string; url: string; original_url?: string } | null;
	} = $props();

	const t = ctx.t;
	const viewport = create_viewport({ min_zoom: 1, max_zoom: 4 });
	let stageEl = $state<HTMLDivElement | null>(null);

	watch(
		() => photo?.url,
		() => {
			viewport.reset();
		}
	);

	function zoomBy(factor: number): void {
		const rect = stageEl?.getBoundingClientRect();
		const cx = rect ? rect.width / 2 : 0;
		const cy = rect ? rect.height / 2 : 0;
		viewport.zoom_at(factor, cx, cy);
	}

	function toggleZoom(): void {
		if (viewport.zoom > 1.05 || Math.abs(viewport.x) > 1 || Math.abs(viewport.y) > 1) {
			viewport.reset();
		} else {
			zoomBy(2.25);
		}
	}

	const isTransformed = $derived(
		viewport.zoom > 1.05 || Math.abs(viewport.x) > 1 || Math.abs(viewport.y) > 1
	);
</script>

<Dialog.Root open={photo !== null} on_open_change={(next: boolean) => !next && (photo = null)}>
	<Dialog.Content class="max-w-5xl">
		{#if photo}
			<Dialog.Header>
				<Dialog.Title class="truncate">{photo.name}</Dialog.Title>
			</Dialog.Header>
			<Stack gap="sm">
				<div
					bind:this={stageEl}
					class="relative h-[min(65dvh,36rem)] w-full overflow-hidden rounded-md border border-border bg-surface-subtle select-none"
					{@attach viewport.surface}
				>
					<div
						class="flex size-full items-center justify-center will-change-transform"
						style:transform={viewport.transform}
						style:transform-origin="0 0"
					>
						<Image
							src={photo.url}
							alt={photo.name}
							class="size-full"
							image_class="pointer-events-none size-full object-contain"
						/>
					</div>
				</div>
				<Cluster justify="between" align="center" gap="xs">
					<Cluster gap="xs" align="center">
						<Button
							variant="outline"
							size="icon"
							disabled={viewport.zoom <= 1}
							aria-label={t('component.photo_zoom_out')}
							onclick={() => zoomBy(0.7)}
						>
							<Icon name="lucide:zoom-out" class="size-4" />
						</Button>
						<Button variant="outline" onclick={toggleZoom} class="tabular-nums">
							{Math.round(viewport.zoom * 100)}%
						</Button>
						<Button
							variant="outline"
							size="icon"
							disabled={viewport.zoom >= 4}
							aria-label={t('component.photo_zoom_in')}
							onclick={() => zoomBy(1.4)}
						>
							<Icon name="lucide:zoom-in" class="size-4" />
						</Button>
						{#if isTransformed}
							<Button variant="ghost" onclick={() => viewport.reset()}>
								<Icon name="lucide:rotate-ccw" class="size-3.5" />
								{t('component.photo_zoom_reset')}
							</Button>
						{/if}
					</Cluster>
					<Cluster gap="xs" align="center">
						<span class="text-meta">{t('component.photo_zoom_hint')}</span>
						<Button
							variant="outline"
							href={photo.original_url ?? photo.url}
							target="_blank"
							rel="noopener noreferrer"
						>
							<Icon name="lucide:external-link" class="size-3.5" />
							{t('component.photo_open_original')}
						</Button>
					</Cluster>
				</Cluster>
			</Stack>
		{/if}
	</Dialog.Content>
</Dialog.Root>
