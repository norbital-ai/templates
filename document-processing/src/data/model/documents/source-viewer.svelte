<script lang="ts">
	import type { FileRef, Id, Json } from '@norbital-ai/fuselage';
	import type { ModelPageContext } from '@norbital-ai/fuselage/page';
	import { Button, Combobox, EmptyState, Icon, Image, PdfPreview, Spinner } from '@norbital-ai/ui';
	import { bind_drag, watch } from '@norbital-ai/ui/behaviors';
	import { observe, observe_once } from '@norbital-ai/ui/effect';
	import { Bound, Center, Cluster, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import type { Snippet } from 'svelte';
	import { boxBetween, type Box, type Place } from '../../../service/reading/+service.js';
	import { drawPage, pdfStream, placed } from './pdf.js';
	import TextSource from './text-source.svelte';

	type Source = {
		readonly id: Id<'source_files'>;
		readonly title: string;
		readonly file: FileRef;
	};
	let {
		ctx,
		sources,
		places,
		values,
		failed,
		selected,
		marking,
		markable = $bindable(false),
		actions,
		on_select,
		on_mark,
		on_cancel_mark
	}: {
		ctx: ModelPageContext<'documents'>;
		sources: readonly Source[];
		places: readonly Place[];
		values: ReadonlyMap<string, Json>;
		failed: ReadonlySet<string>;
		selected: string | null;
		marking: string | null;
		markable?: boolean;
		actions: Snippet<[Source | null]>;
		on_select(path: string): void;
		on_mark(spot: { file: Id<'source_files'>; page: number; box: Box }): void;
		on_cancel_mark?: () => void;
	} = $props();
	const t = ctx.t;
	const sourceCtx = $derived(ctx.with({ run: ['show_source'] }));

	let chosen = $state<string | null>(null);
	let turned = $state(1);
	let zoom = $state(1);
	let viewport = $state<HTMLElement | null>(null);
	let stage = $state<HTMLElement | null>(null);
	let canvas = $state<HTMLCanvasElement | null>(null);
	let room = $state(0);
	let broken = $state<string | null>(null);
	let drawing = $state<Box | null>(null);
	let firstCorner = $state<{ readonly x: number; readonly y: number } | null>(null);
	let pinchScale = $state(1);
	let pinching = $state(false);
	let justDragged = false;
	let lastDragEndAt = 0;
	let imageRatio = $state<string | null>(null);

	const source = $derived(sources.find((one) => one.id === chosen) ?? sources[0] ?? null);
	const file = $derived(source?.file ?? null);
	const kind = $derived(
		file === null
			? 'none'
			: file.mime.startsWith('image/')
				? 'image'
				: file.mime === 'application/pdf'
					? 'pdf'
					: 'text'
	);

	watch(
		() => source?.id,
		() => {
			imageRatio = null;
		}
	);

	watch(
		() => viewport,
		(element) => {
			if (element === null) return;
			room = element.clientWidth;
			const observer = new ResizeObserver((entries) => {
				const width = entries[0]?.contentRect.width;
				if (width !== undefined) room = width;
			});
			observer.observe(element);
			return () => observer.disconnect();
		}
	);

	const pdf = observe(() =>
		file !== null && kind === 'pdf' ? pdfStream(ctx.file_bytes(file)) : null
	);
	const pages = $derived(pdf.current?.numPages ?? 1);
	const page = $derived(Math.min(Math.max(1, turned), pages));
	const width = $derived(Math.round(room * zoom));
	const words = observe_once(() =>
		pdf.current === undefined || canvas === null || width === 0
			? null
			: drawPage(pdf.current, page, canvas, width)
	);

	const place = $derived(
		places.find((one) => one.path === selected && one.file === source?.id) ?? null
	);
	const boxes = $derived(
		places.flatMap((one) => {
			if (one.file !== source?.id || one.page !== page || (kind === 'pdf' && words.loading))
				return [];
			const box = placed(one, words.current ?? [], values.get(one.path));
			return box === null ? [] : [{ path: one.path, quote: one.quote, box }];
		})
	);
	const drawn = $derived(
		kind === 'image' || (kind === 'pdf' && pdf.error === undefined && words.error === undefined)
	);
	watch(
		() => drawn && broken !== source?.id,
		(next) => {
			markable = next;
		}
	);
	watch([() => marking, () => source?.id, () => page], () => {
		firstCorner = null;
	});

	const said = $derived(
		marking !== null
			? firstCorner === null
				? t('viewer.mark', { name: marking })
				: t('viewer.mark_second', { name: marking })
			: place !== null &&
				  (kind === 'image' || kind === 'pdf') &&
				  !words.loading &&
				  !boxes.some((one) => one.path === place.path)
				? place.quote
					? t('viewer.says', { quote: place.quote, page: place.page })
					: t('viewer.on_page', { page: place.page })
				: null
	);

	watch(
		() => selected,
		(path) => {
			const next = places.find((one) => one.path === path);
			if (next === undefined) return;
			chosen = next.file;
			turned = next.page;
		}
	);
	watch([() => selected, () => boxes.length], ([path]) => {
		if (path !== null)
			stage
				?.querySelector(`[data-place="${CSS.escape(path)}"]`)
				?.scrollIntoView({ block: 'center', inline: 'center' });
	});
	function choose(id: string) {
		chosen = id;
		turned = 1;
	}

	const draw = bind_drag({
		threshold: 4,
		disabled: () => marking === null || pinching,
		on_move: ({ x, y, start_x, start_y }) => {
			justDragged = true;
			firstCorner = null;
			const sheet = stage?.getBoundingClientRect();
			if (sheet !== undefined) drawing = boxBetween(sheet, { x: start_x, y: start_y }, { x, y });
		},
		on_end: (_, canceled) => {
			if (!canceled && drawing !== null && source !== null)
				on_mark({ file: source.id, page, box: drawing });
			drawing = null;
			if (justDragged) lastDragEndAt = performance.now();
			justDragged = false;
		}
	});

	function tapMark(event: MouseEvent) {
		if (
			marking === null ||
			justDragged ||
			pinching ||
			performance.now() - lastDragEndAt < 400 ||
			stage === null ||
			source === null
		)
			return;
		const rect = stage.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		const nx = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
		const ny = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
		if (firstCorner === null) {
			firstCorner = { x: nx, y: ny };
			return;
		}
		const box = boxBetween(
			rect,
			{ x: rect.left + firstCorner.x * rect.width, y: rect.top + firstCorner.y * rect.height },
			{ x: event.clientX, y: event.clientY }
		);
		if (box !== null) {
			firstCorner = null;
			on_mark({ file: source.id, page, box });
		} else {
			firstCorner = { x: nx, y: ny };
		}
	}

	const pinchZoom = (node: HTMLElement) => {
		let startDist = 0;
		let startZoom = 1;
		const touchDist = (touches: TouchList) => {
			const a = touches[0];
			const b = touches[1];
			return a === undefined || b === undefined
				? 0
				: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
		};
		const onStart = (event: TouchEvent) => {
			if (event.touches.length === 2) {
				startDist = touchDist(event.touches);
				startZoom = zoom;
				pinching = true;
				pinchScale = 1;
			}
		};
		const onMove = (event: TouchEvent) => {
			if (!pinching || event.touches.length !== 2 || startDist <= 0) return;
			const ratio = touchDist(event.touches) / startDist;
			const next = Math.min(3, Math.max(1, startZoom * ratio));
			pinchScale = next / startZoom;
		};
		const onEnd = (event: TouchEvent) => {
			if (!pinching || event.touches.length >= 2) return;
			const next = Math.min(3, Math.max(1, Math.round(startZoom * pinchScale * 10) / 10));
			pinching = false;
			pinchScale = 1;
			zoom = next;
		};
		node.addEventListener('touchstart', onStart, { passive: true });
		node.addEventListener('touchmove', onMove, { passive: true });
		node.addEventListener('touchend', onEnd, { passive: true });
		node.addEventListener('touchcancel', onEnd, { passive: true });
		return () => {
			node.removeEventListener('touchstart', onStart);
			node.removeEventListener('touchmove', onMove);
			node.removeEventListener('touchend', onEnd);
			node.removeEventListener('touchcancel', onEnd);
		};
	};
	const inset = (box: Box) =>
		`left:${box.x * 100}%;top:${box.y * 100}%;width:${box.w * 100}%;height:${box.h * 100}%`;
</script>

{#snippet overlay()}
	{#each boxes as { path, quote, box }, index (`${path} ${index}`)}
		<button
			type="button"
			data-place={path}
			aria-label={quote ?? path}
			aria-pressed={selected === path}
			class={[
				'source-box absolute -m-0.5 box-content rounded-xs p-0.5 [--hit-target:0px] transition-colors focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none',
				marking !== null && 'pointer-events-none opacity-40',
				selected === path
					? 'bg-brand/25 ring-2 ring-brand'
					: failed.has(path)
						? 'bg-destructive/15 ring-1 ring-destructive hover:bg-destructive/25'
						: 'bg-brand/8 ring-1 ring-brand/40 hover:bg-brand/20'
			]}
			style={inset(box)}
			onclick={() => on_select(path)}
		></button>
	{/each}
	{#if drawing !== null}
		<div
			class="pointer-events-none absolute border-2 border-dashed border-brand bg-brand/15"
			style={inset(drawing)}
		></div>
	{/if}
	{#if firstCorner !== null && marking !== null}
		<div
			class="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-brand shadow-sm"
			style={`left:${firstCorner.x * 100}%;top:${firstCorner.y * 100}%`}
		></div>
	{/if}
{/snippet}

<Stack gap="sm" size="fill" data-source-viewer>
	<Cluster gap="sm" align="center">
		{#if sources.length > 0}
			<div class="min-w-0 flex-1 basis-44">
				<Combobox
					options={sources.map((one) => ({ value: one.id, label: one.title }))}
					value={source?.id ?? null}
					on_change={(next) => {
						if (next !== null) choose(next);
					}}
					searchable={sources.length > 8}
					aria-label={t('viewer.files')}
				/>
			</div>
		{/if}
		{@render actions(source)}
	</Cluster>
	{#if drawn}
		<Inline gap="xs" align="center">
			<Button
				variant="ghost"
				size="icon"
				disabled={zoom <= 1}
				aria-label={t('viewer.zoom_out')}
				onclick={() => (zoom = Math.max(1, zoom - 0.5))}
			>
				<Icon name="lucide:zoom-out" class="size-4" />
			</Button>
			<Button
				variant="ghost"
				size="icon"
				disabled={zoom >= 3}
				aria-label={t('viewer.zoom_in')}
				onclick={() => (zoom = Math.min(3, zoom + 0.5))}
			>
				<Icon name="lucide:zoom-in" class="size-4" />
			</Button>
			{#if pages > 1}
				<Button
					variant="ghost"
					size="icon"
					disabled={page <= 1}
					aria-label={t('viewer.previous')}
					onclick={() => (turned = page - 1)}
				>
					<Icon name="lucide:chevron-left" class="size-4" />
				</Button>
				<span class="text-meta tabular-nums">{t('viewer.page_of', { page, pages })}</span>
				<Button
					variant="ghost"
					size="icon"
					disabled={page >= pages}
					aria-label={t('viewer.next')}
					onclick={() => (turned = page + 1)}
				>
					<Icon name="lucide:chevron-right" class="size-4" />
				</Button>
			{/if}
		</Inline>
	{/if}

	<Bound size="fill" clip bind:ref={viewport} class="bg-muted/40 relative rounded-md border">
		<Scroll axis="both" name={t('viewer.files')} size="fill" fade={false}>
			{#if source === null || file === null}
				<EmptyState title={t('viewer.empty')} icon="file" size="fill" />
			{:else if kind === 'text'}
				{#if sourceCtx !== null}
					<TextSource ctx={sourceCtx} source={source.id} quote={place?.quote ?? null} />
				{:else}
					<EmptyState title={t('viewer.empty')} icon="file" size="fill" />
				{/if}
			{:else if broken === source.id}
				<EmptyState
					title={t('viewer.failed')}
					hint={t('viewer.failed_hint')}
					icon="alert"
					size="fill"
				/>
			{:else if !drawn}
				<PdfPreview
					url={ctx.file_url(file)}
					title={source.title}
					filename={file.name}
					height="100%"
				/>
			{:else}
				<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
				<div
					bind:this={stage}
					{@attach draw}
					{@attach pinchZoom}
					onclick={tapMark}
					class={[
						'relative bg-white select-none',
						marking !== null && 'cursor-crosshair touch-none'
					]}
					style:width={width > 0 ? `${width}px` : '100%'}
					style:aspect-ratio={kind === 'image' ? (imageRatio ?? '210 / 297') : undefined}
					style:transform={pinchScale !== 1 ? `scale(${pinchScale})` : undefined}
					style:transform-origin="top left"
				>
					{#if kind === 'image'}
						<Image
							src={ctx.file_url(file)}
							alt={source.title}
							class="block size-full"
							image_class="block size-full object-contain"
							draggable="false"
							onload={(event) => {
								const img = event.currentTarget as HTMLImageElement;
								if (img.naturalWidth > 0 && img.naturalHeight > 0) {
									imageRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
								}
							}}
							onerror={() => (broken = source.id)}
						/>
					{:else}
						<canvas bind:this={canvas} class="block w-full"></canvas>
					{/if}
					{@render overlay()}
				</div>
				{#if kind === 'pdf' && words.current === undefined}
					<Center><Spinner class="size-5" /></Center>
				{/if}
			{/if}
		</Scroll>
		{#if said !== null}
			<div
				class="bg-popover text-popover-foreground shadow-deep absolute inset-x-2 bottom-2 flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
				role="status"
			>
				<span class="min-w-0 flex-1 break-words">{said}</span>
				{#if marking !== null && on_cancel_mark !== undefined}
					<Button variant="ghost" class="shrink-0" onclick={on_cancel_mark}>
						{t('action.cancel')}
					</Button>
				{/if}
			</div>
		{/if}
	</Bound>
</Stack>

<style>
	@media (pointer: coarse) {
		.source-box::after {
			content: '';
			position: absolute;
			top: 50%;
			left: 50%;
			min-width: 2.75rem;
			min-height: 2.75rem;
			width: 100%;
			height: 100%;
			transform: translate(-50%, -50%);
		}
	}
</style>
