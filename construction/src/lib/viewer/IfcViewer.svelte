<script lang="ts">
	import { Effect } from 'effect';
	import {
		Badge,
		Button,
		cn,
		Icon,
		Popover,
		SegmentedControl,
		type SegmentedOption,
		Spinner,
		Surface,
		toast
	} from '@norbital-ai/ui';
	import { attach, fork } from '@norbital-ai/ui/effect';
	import { Bound, Cluster, Grid, Imposter, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import {
		create_disclosure,
		create_slider,
		create_switch,
		watch
	} from '@norbital-ai/ui/behaviors';
	import {
		ViewerOperationFailed,
		applyClippingPlanes,
		applyNavigationControls,
		applyVisibilityEffect,
		clearSelectionEffect,
		createViewerRuntime,
		disposeRuntime,
		focusSelectedEffect,
		framePresetEffect,
		listModelGeometryIdsEffect,
		loadFragmentsIntoRuntime,
		loadModelCategoriesEffect,
		normalizeFileUrlForSameOrigin,
		nudgeCameraEffect,
		pickElementEffect,
		resolveFragmentBytes,
		showWholeModelEffect,
		syncMarkerVisualizationEffect,
		zoomByEffect,
		type CameraPreset,
		type IFCViewerRuntime,
		type LoadBanner,
		type ModelBounds,
		type NavMode,
		type ViewerCategory
	} from './engine.js';
	import { messageOf, type IFCSelectedElement, type IFCViewerProps } from './types.js';

	const PICK_DRAG_THRESHOLD_PX = 5;

	let {
		t,
		src,
		alt,
		markers = [],
		markerGroups,
		tasks = [],
		focus = null,
		initialNavMode = 'orbit',
		taggedExpressIds = [],
		onToggleTag,
		onSelectElement,
		selectedExtra,
		onClearFocus,
		onCreateTask,
		onOpenTask,
		excludeClasses
	}: IFCViewerProps = $props();

	const normalizedExcludeClasses = $derived(
		excludeClasses && excludeClasses.length > 0
			? [...new Set(excludeClasses.map((c) => c.trim().toUpperCase()).filter(Boolean))].sort()
			: ['IFCOPENINGELEMENT', 'IFCSPACE']
	);
	const excludeCacheSuffix = $derived(normalizedExcludeClasses.join(','));
	const focusKey = $derived(focus === null ? '' : `${focus.label}:${focus.expressIds.join(',')}`);
	const trimmedSrc = $derived(src?.trim() ?? '');
	const markerKey = $derived(markers.join(','));
	const normalizedMarkerGroups = $derived(
		(markerGroups ?? [])
			.map((g) => ({ label: g.label, color: g.color, expressIds: g.expressIds }))
			.filter((g) => g.expressIds.length > 0)
	);
	const markerGroupsKey = $derived(JSON.stringify(normalizedMarkerGroups));

	type HiddenElement = { readonly expressId: number; readonly label: string };
	type VisibilityState =
		| { readonly mode: 'all' }
		| { readonly mode: 'isolated'; readonly expressId: number }
		| {
				readonly mode: 'hidden';
				readonly categories: readonly string[];
				readonly elements: readonly HiddenElement[];
		  };

	let framedFocusKey = '';
	let selectedItem = $state<IFCSelectedElement | null>(null);
	let loadBanner = $state<LoadBanner>('none');
	let interactionLocked = $state(false);
	let navMode = $derived<NavMode>(initialNavMode);
	let shiftPanning = $state(false);
	let propertiesOpen = $state(false);
	let toolsMenuOpen = $state(false);
	let activePanel = $state<'none' | 'section' | 'visibility'>('none');
	let modelCategories = $state<readonly ViewerCategory[]>([]);
	let visibility = $state<VisibilityState>({ mode: 'all' });
	let modelBounds = $state<ModelBounds | null>(null);
	let cutX = $state(100);
	let cutY = $state(100);
	let cutZ = $state(100);
	let viewer = $state.raw<IFCViewerRuntime | null>(null);
	let markerSyncFrame = $state.raw(0);
	let pointerDown = $state.raw<{
		readonly x: number;
		readonly y: number;
		readonly button: number;
	} | null>(null);

	const selectedElementTasks = $derived.by(() => {
		const picked = selectedItem?.expressId;
		return picked === undefined ? [] : tasks.filter((task) => task.expressIds.includes(picked));
	});
	const sectionActive = $derived(cutX < 100 || cutY < 100 || cutZ < 100);
	const hiddenCategorySet = $derived(
		visibility.mode === 'hidden' ? new Set(visibility.categories) : new Set<string>()
	);
	const hiddenElements = $derived(visibility.mode === 'hidden' ? visibility.elements : []);
	const isolatedExpressId = $derived(visibility.mode === 'isolated' ? visibility.expressId : null);
	const hiddenIdCount = $derived.by(() => {
		if (visibility.mode === 'all') return 0;
		if (visibility.mode === 'isolated')
			return Math.max(1, modelCategories.reduce((sum, c) => sum + c.ids.length, 0) - 1);
		const ids = new Set<number>();
		for (const cat of modelCategories) {
			if (hiddenCategorySet.has(cat.name)) {
				for (const id of cat.ids) ids.add(id);
			}
		}
		for (const el of visibility.elements) ids.add(el.expressId);
		return ids.size;
	});
	const visibilityActive = $derived(visibility.mode !== 'all');
	const effectivePan = $derived(navMode === 'pan' || shiftPanning);
	const loadingMessage = $derived(
		loadBanner === 'downloading'
			? t('component.downloading_ifc_model')
			: loadBanner === 'converting'
				? t('component.converting_ifc_model')
				: loadBanner === 'loading'
					? t('component.loading_ifc_model')
					: ''
	);
	const canvasCursorClass = $derived(
		interactionLocked
			? 'cursor-default touch-pan-y'
			: effectivePan
				? 'cursor-move touch-none'
				: navMode === 'inspect'
					? 'cursor-crosshair touch-none'
					: 'cursor-grab active:cursor-grabbing touch-none'
	);

	function logViewerFailure(action: string) {
		return (failure: unknown) => {
			toast.error(`${action}: ${messageOf(failure)}`);
		};
	}

	function resetAxes() {
		cutX = 100;
		cutY = 100;
		cutZ = 100;
	}
	function resetVisibilityState() {
		visibility = { mode: 'all' };
	}
	function syncVisibility(runtime: IFCViewerRuntime | null = viewer) {
		if (!runtime?.currentGroup) return;
		if (visibility.mode === 'isolated') {
			const keep = visibility.expressId;
			fork(
				listModelGeometryIdsEffect(runtime).pipe(
					Effect.andThen((all) =>
						applyVisibilityEffect(runtime, new Set(all.filter((id) => id !== keep)))
					)
				),
				logViewerFailure('isolate-visibility')
			);
			return;
		}
		const hidden = new Set<number>();
		if (visibility.mode === 'hidden') {
			for (const cat of modelCategories) {
				if (hiddenCategorySet.has(cat.name)) {
					for (const id of cat.ids) hidden.add(id);
				}
			}
			for (const el of visibility.elements) hidden.add(el.expressId);
		}
		fork(applyVisibilityEffect(runtime, hidden), logViewerFailure('apply-visibility'));
	}
	function showAllAssets() {
		resetVisibilityState();
		syncVisibility();
	}
	function toggleCategoryVisibility(categoryName: string) {
		const prevCats = visibility.mode === 'hidden' ? visibility.categories : [];
		const prevEls = visibility.mode === 'hidden' ? visibility.elements : [];
		const nextCats = prevCats.includes(categoryName)
			? prevCats.filter((c) => c !== categoryName)
			: [...prevCats, categoryName];
		visibility =
			nextCats.length === 0 && prevEls.length === 0
				? { mode: 'all' }
				: { mode: 'hidden', categories: nextCats, elements: prevEls };
	}
	function hideSelectedElement() {
		if (!selectedItem) return;
		const { expressId, title } = selectedItem;
		const prevCats = visibility.mode === 'hidden' ? visibility.categories : [];
		const prevEls = visibility.mode === 'hidden' ? visibility.elements : [];
		const nextEls = prevEls.some((el) => el.expressId === expressId)
			? prevEls
			: [...prevEls, { expressId, label: title }];
		visibility = { mode: 'hidden', categories: prevCats, elements: nextEls };
		clearSelection();
	}
	function isolateSelectedElement() {
		if (!selectedItem) return;
		visibility = { mode: 'isolated', expressId: selectedItem.expressId };
	}
	function unhideElement(expressId: number) {
		if (visibility.mode !== 'hidden') return;
		const nextEls = visibility.elements.filter((el) => el.expressId !== expressId);
		visibility =
			visibility.categories.length === 0 && nextEls.length === 0
				? { mode: 'all' }
				: { mode: 'hidden', categories: visibility.categories, elements: nextEls };
	}
	function resetSelectionState() {
		propertiesOpen = false;
		if (selectedItem !== null) {
			selectedItem = null;
			onSelectElement?.(null);
		}
	}
	function clearSelection() {
		resetSelectionState();
		if (viewer) fork(clearSelectionEffect(viewer), logViewerFailure('clear-selection'));
	}
	function framePreset(preset: CameraPreset) {
		if (viewer)
			fork(framePresetEffect(viewer, modelBounds, preset, true), logViewerFailure('frame-preset'));
	}
	function zoomBy(direction: 1 | -1) {
		if (viewer) fork(zoomByEffect(viewer, modelBounds, direction), logViewerFailure('zoom-camera'));
	}
	function focusSelected() {
		if (viewer && selectedItem?.pin)
			fork(focusSelectedEffect(viewer, selectedItem.pin), logViewerFailure('focus-selected'));
	}

	function cancelMarkerFrame() {
		if (markerSyncFrame !== 0 && typeof globalThis.cancelAnimationFrame === 'function') {
			cancelAnimationFrame(markerSyncFrame);
			markerSyncFrame = 0;
		}
	}
	function runMarkerSync() {
		const runtime = viewer;
		if (!runtime?.currentGroup) return;
		fork(
			syncMarkerVisualizationEffect(runtime, {
				focus,
				focusKey,
				framedFocusKey,
				markers,
				markerGroups: normalizedMarkerGroups
			}).pipe(
				Effect.tap((nextKey) =>
					Effect.sync(() => {
						framedFocusKey = nextKey;
					})
				)
			),
			(failure) => {
				loadBanner = { error: messageOf(failure) };
			}
		);
	}
	function scheduleMarkerVisualization() {
		if (typeof globalThis.requestAnimationFrame !== 'function') return runMarkerSync();
		cancelMarkerFrame();
		markerSyncFrame = requestAnimationFrame(() => {
			markerSyncFrame = 0;
			runMarkerSync();
		});
	}

	const viewerAttach = $derived(
		attach((node: HTMLDivElement) =>
			Effect.gen(function* () {
				if (!trimmedSrc) {
					cancelMarkerFrame();
					resetSelectionState();
					resetVisibilityState();
					modelCategories = [];
					viewer = null;
					modelBounds = null;
					loadBanner = 'none';
					return;
				}
				loadBanner = 'loading';
				const { fetchUrl, cacheKey } = yield* normalizeFileUrlForSameOrigin(
					trimmedSrc,
					window.location.origin
				);
				const [runtime, fragmentBytes] = yield* Effect.all(
					[
						Effect.acquireRelease(createViewerRuntime(node, effectivePan), (rt) =>
							Effect.gen(function* () {
								if (viewer === rt) {
									viewer = null;
									resetSelectionState();
								}
								yield* disposeRuntime(rt).pipe(
									Effect.tapError((error) =>
										Effect.logWarning('[IFCViewer] Failed to dispose viewer runtime', error)
									),
									Effect.ignore
								);
							})
						),
						resolveFragmentBytes(
							fetchUrl,
							`${cacheKey}::excl=${excludeCacheSuffix}`,
							normalizedExcludeClasses,
							t,
							(b) => {
								loadBanner = b;
							}
						)
					],
					{ concurrency: 'unbounded' }
				);
				viewer = runtime;
				runtime.world.camera.enabled = !interactionLocked;
				loadBanner = 'loading';
				modelBounds = yield* loadFragmentsIntoRuntime(
					runtime,
					fetchUrl,
					fragmentBytes,
					t,
					effectivePan,
					cutX,
					cutY,
					cutZ
				);
				resetVisibilityState();
				modelCategories = yield* loadModelCategoriesEffect(runtime);
				loadBanner = 'none';
				scheduleMarkerVisualization();
				yield* Effect.never;
			}).pipe(
				Effect.catch((error) => {
					const cause = error instanceof ViewerOperationFailed ? error.cause : error;
					loadBanner = {
						error:
							cause instanceof DOMException && cause.name === 'AbortError'
								? t('component.ifc_download_timed_out')
								: error instanceof Error
									? messageOf(error)
									: t('component.ifc_load_failed')
					};
					return Effect.logError('[IFCViewer] Failed to initialize or load IFC viewer.', error);
				}),
				Effect.ensuring(Effect.sync(cancelMarkerFrame))
			)
		)
	);

	function handleCanvasClick(event: MouseEvent) {
		const down = pointerDown;
		pointerDown = null;
		if (
			down !== null &&
			(down.button !== 0 ||
				Math.hypot(event.clientX - down.x, event.clientY - down.y) > PICK_DRAG_THRESHOLD_PX)
		) {
			return;
		}
		if (interactionLocked || (effectivePan && !(event.metaKey || event.ctrlKey))) return;
		const runtime = viewer;
		if (!runtime?.currentGroup) return;
		fork(
			pickElementEffect(runtime, t).pipe(
				Effect.tap((picked) =>
					Effect.sync(() => {
						if (viewer !== runtime) return;
						if (picked === null) clearSelection();
						else {
							selectedItem = picked;
							onSelectElement?.(picked);
						}
					})
				)
			),
			(failure) => {
				loadBanner = { error: messageOf(failure) };
			}
		);
	}

	function handleCanvasKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') return clearSelection();
		if (!viewer || interactionLocked) return;
		if (event.key.toLowerCase() === 'r') {
			event.preventDefault();
			return framePreset('iso');
		}
		const nudge = nudgeCameraEffect(viewer, modelBounds, event.key);
		if (nudge) {
			event.preventDefault();
			fork(nudge, logViewerFailure('nudge-camera'));
		}
	}

	watch(
		() => interactionLocked,
		(locked) => {
			if (viewer) viewer.world.camera.enabled = !locked;
		}
	);
	watch(
		() => effectivePan,
		(pan) => {
			if (viewer) applyNavigationControls(viewer, pan);
		}
	);
	watch(
		() => [markerKey, markerGroupsKey] as const,
		() => scheduleMarkerVisualization()
	);
	watch(
		() => [cutX, cutY, cutZ, modelBounds] as const,
		() => {
			if (viewer) applyClippingPlanes(viewer, modelBounds, cutX, cutY, cutZ);
		}
	);
	watch(
		() => [visibility, modelCategories] as const,
		() => {
			syncVisibility();
		}
	);
	watch(
		() => focusKey,
		(key) => {
			if (!viewer?.currentGroup) return;
			if (key !== '') return scheduleMarkerVisualization();
			framedFocusKey = '';
			fork(
				showWholeModelEffect(viewer, modelBounds).pipe(
					Effect.andThen(Effect.sync(scheduleMarkerVisualization))
				),
				logViewerFailure('show-whole-model')
			);
		}
	);

	const axisSliders = $derived([
		{
			id: 'y',
			label: t('component.axis_y_elevation'),
			value: cutY,
			slider: create_slider({
				min: 0,
				max: 100,
				step: 1,
				value: () => cutY,
				on_change: (v) => (cutY = v),
				label: t('component.axis_y_elevation')
			})
		},
		{
			id: 'x',
			label: t('component.axis_x_section'),
			value: cutX,
			slider: create_slider({
				min: 0,
				max: 100,
				step: 1,
				value: () => cutX,
				on_change: (v) => (cutX = v),
				label: t('component.axis_x_section')
			})
		},
		{
			id: 'z',
			label: t('component.axis_z_section'),
			value: cutZ,
			slider: create_slider({
				min: 0,
				max: 100,
				step: 1,
				value: () => cutZ,
				on_change: (v) => (cutZ = v),
				label: t('component.axis_z_section')
			})
		}
	]);

	const navModes: readonly SegmentedOption<NavMode>[] = $derived([
		{ value: 'orbit', label: t('component.nav_mode_orbit'), icon: 'lucide:orbit' },
		{ value: 'pan', label: t('component.nav_mode_pan'), icon: 'lucide:hand' },
		{
			value: 'inspect',
			label: t('component.nav_mode_inspect'),
			icon: 'lucide:mouse-pointer-click'
		}
	]);
	const propertiesDisclosure = create_disclosure({
		open: () => propertiesOpen,
		on_open_change: (n) => (propertiesOpen = n)
	});
	const sectionDisclosure = create_disclosure({
		open: () => activePanel === 'section',
		on_open_change: (n) => {
			activePanel = n ? 'section' : activePanel === 'section' ? 'none' : activePanel;
		}
	});
	const visibilityDisclosure = create_disclosure({
		open: () => activePanel === 'visibility',
		on_open_change: (n) => {
			activePanel = n ? 'visibility' : activePanel === 'visibility' ? 'none' : activePanel;
		}
	});
	const lockSwitch = create_switch({
		checked: () => interactionLocked,
		on_change: (n) => (interactionLocked = n)
	});
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Shift') shiftPanning = true;
	}}
	onkeyup={(e) => {
		if (e.key === 'Shift') shiftPanning = false;
	}}
	onblur={() => (shiftPanning = false)}
/>

<Bound
	size="fill"
	min_height="min(30rem, 55dvh)"
	clip
	class="relative rounded-control border border-border bg-muted"
>
	<Imposter placement="fill">
		<div
			class={cn(
				'size-full overscroll-contain border-0 bg-transparent text-left',
				canvasCursorClass
			)}
			role="application"
			tabindex={0}
			aria-label={alt ?? t('component.ifc_model_preview')}
			onpointerdown={(e) => {
				pointerDown = { x: e.clientX, y: e.clientY, button: e.button };
			}}
			onclick={handleCanvasClick}
			onkeydown={handleCanvasKeydown}
			{@attach viewerAttach}
		></div>
	</Imposter>

	{#if loadBanner === 'downloading' || loadBanner === 'converting' || loadBanner === 'loading'}
		<Imposter placement="fill" class="pointer-events-auto">
			<Bound size="fill" pad="md" class="bg-surface-muted">
				<Inline align="center" justify="center" gap="sm" size="fill" aria-busy="true">
					<Spinner />
					<p class="text-xs text-muted-foreground">{loadingMessage}</p>
				</Inline>
			</Bound>
		</Imposter>
	{:else if typeof loadBanner === 'object'}
		<Imposter placement="fill" class="pointer-events-auto">
			<Bound size="fill" pad="md" class="bg-surface-muted">
				<Inline align="center" justify="center" size="fill">
					<p class="max-w-sm text-center text-xs text-destructive">{loadBanner.error}</p>
				</Inline>
			</Bound>
		</Imposter>
	{:else if !trimmedSrc}
		<Imposter placement="fill">
			<Bound size="fill" pad="md" class="bg-surface-muted">
				<Inline align="center" justify="center" size="fill">
					<p class="text-xs text-muted-foreground">{t('component.no_ifc_model')}</p>
				</Inline>
			</Bound>
		</Imposter>
	{/if}

	<Imposter placement="top-end" offset="sm" class="pointer-events-none max-w-[calc(100%-1rem)]">
		<Stack align="end" gap="xs" class="pointer-events-auto">
			<Inline gap="xs" align="center">
				<SegmentedControl
					options={navModes}
					value={navMode}
					on_change={(next) => (navMode = next)}
					label={t('component.nav_mode')}
					icon_only
				/>
				<div
					class="hidden @sm:flex items-center gap-1 rounded-control border border-border bg-popover/90 p-0.5 backdrop-blur-xs"
				>
					<Button
						size="icon"
						variant="ghost"
						hint={t('component.zoom_in')}
						onclick={() => zoomBy(1)}
					>
						<Icon name="lucide:zoom-in" class="size-3.5" />
					</Button>
					<Button
						size="icon"
						variant="ghost"
						hint={t('component.zoom_out')}
						onclick={() => zoomBy(-1)}
					>
						<Icon name="lucide:zoom-out" class="size-3.5" />
					</Button>
					<Button
						size="icon"
						variant="ghost"
						hint={t('component.reset_camera_view')}
						onclick={() => framePreset('iso')}
					>
						<Icon name="lucide:maximize-2" class="size-3.5" />
					</Button>
					<span class="h-4 w-px bg-border" aria-hidden="true"></span>
					<Button
						{...visibilityDisclosure.trigger_attrs()}
						size="icon"
						variant={activePanel === 'visibility' || visibilityActive ? 'secondary' : 'ghost'}
						hint={t('component.visibility_panel')}
					>
						<Icon name={visibilityActive ? 'lucide:eye-off' : 'lucide:eye'} class="size-3.5" />
					</Button>
					<Button
						{...sectionDisclosure.trigger_attrs()}
						size="icon"
						variant={activePanel === 'section' || sectionActive ? 'secondary' : 'ghost'}
						hint={t('component.axis_section_scrubbers')}
					>
						<Icon name="lucide:sliders-horizontal" class="size-3.5" />
					</Button>
					<Button
						{...lockSwitch.attrs()}
						size="icon"
						variant={interactionLocked ? 'secondary' : 'ghost'}
						hint={interactionLocked
							? t('component.unlock_model_navigation')
							: t('component.lock_model_navigation')}
					>
						<Icon name={interactionLocked ? 'lucide:lock' : 'lucide:unlock'} class="size-3.5" />
					</Button>
				</div>

				<div
					class="flex @sm:hidden items-center gap-0.5 rounded-control border border-border bg-popover/90 p-0.5 backdrop-blur-xs"
				>
					<Button
						size="icon"
						variant="ghost"
						hint={t('component.reset_camera_view')}
						onclick={() => framePreset('iso')}
					>
						<Icon name="lucide:maximize-2" class="size-3.5" />
					</Button>
					<Popover.Root bind:open={toolsMenuOpen}>
						<Popover.Trigger>
							{#snippet child({ props })}
								<Button
									{...props}
									size="icon"
									variant={activePanel !== 'none' ||
									visibilityActive ||
									sectionActive ||
									interactionLocked
										? 'secondary'
										: 'ghost'}
									aria-label={t('component.viewer_tools')}
									hint={t('component.viewer_tools')}
								>
									<Icon name="lucide:ellipsis-vertical" class="size-3.5" />
								</Button>
							{/snippet}
						</Popover.Trigger>
						<Popover.Content align="end" class="w-56 p-2">
							<Stack gap="sm">
								<Inline gap="xs" align="center" justify="between">
									<Button variant="outline" class="flex-1" onclick={() => zoomBy(1)}>
										<Icon name="lucide:zoom-in" class="size-3.5" />
										{t('component.zoom_in')}
									</Button>
									<Button variant="outline" class="flex-1" onclick={() => zoomBy(-1)}>
										<Icon name="lucide:zoom-out" class="size-3.5" />
										{t('component.zoom_out')}
									</Button>
								</Inline>
								{#if modelBounds}
									<Stack gap="xs">
										<span class="text-overline">{t('component.view_presets')}</span>
										<Cluster gap="xs">
											{#each [['iso', t('component.view_iso')], ['top', t('component.view_top')], ['front', t('component.view_front')], ['side', t('component.view_side')]] as const as [preset, label] (preset)}
												<Button
													variant="outline"
													onclick={() => {
														framePreset(preset);
														toolsMenuOpen = false;
													}}
												>
													{label}
												</Button>
											{/each}
										</Cluster>
									</Stack>
								{/if}
								<Stack gap="xs">
									<Button
										variant={activePanel === 'visibility' || visibilityActive
											? 'secondary'
											: 'ghost'}
										class="w-full justify-start"
										onclick={() => {
											activePanel = activePanel === 'visibility' ? 'none' : 'visibility';
											toolsMenuOpen = false;
										}}
									>
										<Icon
											name={visibilityActive ? 'lucide:eye-off' : 'lucide:eye'}
											class="size-3.5"
										/>
										{t('component.visibility_panel')}
									</Button>
									<Button
										variant={activePanel === 'section' || sectionActive ? 'secondary' : 'ghost'}
										class="w-full justify-start"
										onclick={() => {
											activePanel = activePanel === 'section' ? 'none' : 'section';
											toolsMenuOpen = false;
										}}
									>
										<Icon name="lucide:sliders-horizontal" class="size-3.5" />
										{t('component.axis_section_scrubbers')}
									</Button>
									<Button
										variant={interactionLocked ? 'secondary' : 'ghost'}
										class="w-full justify-start"
										onclick={() => {
											interactionLocked = !interactionLocked;
											toolsMenuOpen = false;
										}}
									>
										<Icon
											name={interactionLocked ? 'lucide:lock' : 'lucide:unlock'}
											class="size-3.5"
										/>
										{interactionLocked
											? t('component.unlock_model_navigation')
											: t('component.lock_model_navigation')}
									</Button>
								</Stack>
							</Stack>
						</Popover.Content>
					</Popover.Root>
				</div>
			</Inline>

			{#if modelBounds}
				<div
					class="hidden @sm:flex items-center gap-0.5 rounded-control border border-border bg-popover/90 p-0.5 backdrop-blur-xs"
				>
					{#each [['iso', t('component.view_iso')], ['top', t('component.view_top')], ['front', t('component.view_front')], ['side', t('component.view_side')]] as const as [preset, label] (preset)}
						<Button
							variant="ghost"
							class="hit-expand h-6 px-2 text-tiny text-muted-foreground"
							onclick={() => framePreset(preset)}
						>
							{label}
						</Button>
					{/each}
				</div>
			{/if}

			{#if activePanel === 'visibility' && modelBounds}
				<div {...visibilityDisclosure.content_attrs()} class="w-[min(14rem,calc(100cqi-1rem))]">
					<Surface tone="popover" padding="xs" radius="control">
						<Stack gap="sm">
							<Inline align="center" justify="between" gap="sm">
								<p class="text-overline">{t('component.visibility_panel')}</p>
								{#if visibilityActive}
									<Button
										variant="ghost"
										class="hit-expand h-6 px-1.5 text-tiny text-primary"
										onclick={showAllAssets}
									>
										{t('component.visibility_show_all')}
									</Button>
								{/if}
							</Inline>
							{#if modelCategories.length === 0}
								<p class="text-micro text-muted-foreground">{t('component.visibility_empty')}</p>
							{:else}
								<Stack gap="xs">
									<p class="text-tiny font-medium text-muted-foreground">
										{t('component.visibility_categories')}
									</p>
									<Scroll axis="y" name={t('component.visibility_categories')} max="compact">
										<Stack gap="none">
											{#each modelCategories as cat (cat.name)}
												{@const hidden =
													isolatedExpressId !== null || hiddenCategorySet.has(cat.name)}
												<button
													type="button"
													class="flex min-h-8 pointer-coarse:min-h-10 w-full items-center justify-between gap-2 rounded-inset px-1.5 py-1 text-left text-micro transition-colors hover:bg-muted active:bg-accent"
													aria-pressed={hidden}
													onclick={() => toggleCategoryVisibility(cat.name)}
												>
													<div class="min-w-0">
														<Inline align="center" gap="xs">
															<Icon
																name={hidden ? 'lucide:eye-off' : 'lucide:eye'}
																class="size-3 shrink-0 {hidden
																	? 'text-muted-foreground/60'
																	: 'text-foreground'}"
															/>
															<span
																class="truncate {hidden
																	? 'text-muted-foreground line-through'
																	: 'text-foreground'}"
															>
																{cat.label}
															</span>
														</Inline>
													</div>
													<span class="shrink-0 tabular-nums text-tiny text-muted-foreground">
														{cat.ids.length}
													</span>
												</button>
											{/each}
										</Stack>
									</Scroll>
								</Stack>
							{/if}
							{#if hiddenElements.length > 0}
								<Stack gap="xs">
									<p class="text-tiny font-medium text-muted-foreground">
										{t('component.visibility_hidden_elements')}
									</p>
									<Scroll axis="y" name={t('component.visibility_hidden_elements')} max="compact">
										<Stack gap="none">
											{#each hiddenElements as el (el.expressId)}
												<div
													class="flex items-center justify-between gap-2 rounded-inset px-1.5 py-0.5 text-micro"
												>
													<span class="min-w-0 truncate text-muted-foreground">
														{el.label} · #{el.expressId}
													</span>
													<Button
														variant="ghost"
														class="hit-expand h-6 shrink-0 px-1.5 text-tiny text-primary"
														onclick={() => unhideElement(el.expressId)}
													>
														{t('component.visibility_unhide')}
													</Button>
												</div>
											{/each}
										</Stack>
									</Scroll>
								</Stack>
							{/if}
						</Stack>
					</Surface>
				</div>
			{/if}

			{#if activePanel === 'section' && modelBounds}
				<div {...sectionDisclosure.content_attrs()} class="w-[min(12.5rem,calc(100cqi-1rem))]">
					<Surface tone="popover" padding="xs" radius="control">
						<Stack gap="sm">
							<Inline align="center" justify="between" gap="sm">
								<p class="text-overline">
									{t('component.axis_section_scrubbers')}
								</p>
								{#if sectionActive}
									<Button
										variant="ghost"
										class="hit-expand h-6 px-1.5 text-tiny text-primary"
										onclick={resetAxes}
									>
										{t('component.reset_axes')}
									</Button>
								{/if}
							</Inline>
							{#each axisSliders as axis (axis.id)}
								<Stack gap="none">
									<Inline align="center" justify="between" class="text-micro leading-tight">
										<span class="text-muted-foreground">{axis.label}</span>
										<span class="tabular-nums text-foreground">{axis.value}%</span>
									</Inline>
									<div
										class="relative flex h-3.5 pointer-coarse:h-11 w-full cursor-pointer touch-none items-center"
										{@attach axis.slider.track}
									>
										<div class="h-1 w-full rounded-full bg-muted">
											<div
												class="h-full rounded-full bg-primary"
												style={`width: ${axis.slider.percent}%`}
											></div>
										</div>
										<div
											class="absolute top-1/2 size-2.5 pointer-coarse:size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary bg-background shadow-xs"
											style={`left: ${axis.slider.percent}%`}
											{...axis.slider.thumb_attrs()}
										></div>
									</div>
								</Stack>
							{/each}
						</Stack>
					</Surface>
				</div>
			{/if}
		</Stack>
	</Imposter>

	{#if selectedItem || focus || normalizedMarkerGroups.length > 0 || visibilityActive}
		<Imposter
			placement="bottom-start"
			offset="sm"
			class="pointer-events-none max-w-[calc(100%-1rem)]"
			aria-label={t('component.marker_legend')}
		>
			<Stack gap="xs" align="start">
				{#if selectedItem}
					{@const item = selectedItem}
					<div class="w-72 max-w-full">
						<Surface tone="popover" padding="xs" radius="control" class="pointer-events-auto">
							<Stack gap="xs" divided>
								<Stack gap="xs">
									<Inline align="start" justify="between" gap="xs">
										<button
											{...propertiesDisclosure.trigger_attrs()}
											class="min-w-0 flex-1 rounded-inset px-1 py-0.5 text-left transition-colors hover:bg-muted active:bg-accent"
										>
											<Inline align="center" justify="between" gap="xs">
												<div class="min-w-0">
													<span
														class="block truncate text-xs font-medium leading-tight text-foreground"
													>
														{item.title}
													</span>
													<span
														class="block truncate text-micro leading-tight text-muted-foreground"
													>
														{#if item.subtitle}{item.subtitle} ·
														{/if}#{item.expressId}
													</span>
												</div>
												<Icon
													name="lucide:chevron-down"
													class="size-3.5 shrink-0 text-muted-foreground transition-transform {propertiesOpen
														? 'rotate-180'
														: ''}"
												/>
											</Inline>
										</button>
										<Button
											size="icon"
											variant="ghost"
											class="shrink-0"
											hint={t('component.clear_selected_element')}
											onclick={clearSelection}
										>
											<Icon name="lucide:x" class="size-3.5" />
										</Button>
									</Inline>
									<Cluster gap="xs" align="center">
										{#if item.pin}
											<Button
												variant="ghost"
												class="hit-expand h-6 px-2 text-tiny"
												hint={t('component.focus_selected_element')}
												onclick={focusSelected}
											>
												<Icon name="lucide:focus" class="size-3" />
												{t('component.focus_short')}
											</Button>
										{/if}
										<Button
											variant="ghost"
											class="hit-expand h-6 px-2 text-tiny"
											hint={t('component.hide_selected_element')}
											onclick={hideSelectedElement}
										>
											<Icon name="lucide:eye-off" class="size-3" />
											{t('component.hide_short')}
										</Button>
										<Button
											variant={isolatedExpressId === item.expressId ? 'secondary' : 'ghost'}
											class="hit-expand h-6 px-2 text-tiny"
											hint={t('component.isolate_selected_element')}
											onclick={isolateSelectedElement}
										>
											<Icon name="lucide:scan-eye" class="size-3" />
											{t('component.isolate_short')}
										</Button>
									</Cluster>
								</Stack>

								{#if selectedExtra}
									<div class="pt-1">
										{@render selectedExtra(item)}
									</div>
								{/if}

								{#if onToggleTag}
									{@const isTagged = taggedExpressIds.includes(item.expressId)}
									<div class="pt-1">
										<Inline align="center" justify="between" gap="xs">
											<span class="text-micro leading-tight text-muted-foreground">
												{isTagged
													? t('tasks.bim_element_tagged')
													: t('tasks.bim_element_not_tagged')}
											</span>
											<Button
												variant={isTagged ? 'outline' : 'brand'}
												onclick={() => onToggleTag?.(item)}
											>
												<Icon name={isTagged ? 'lucide:x' : 'lucide:tag'} class="size-3.5" />
												{isTagged ? t('tasks.bim_untag_element') : t('tasks.bim_tag_element')}
											</Button>
										</Inline>
									</div>
								{/if}

								{#if onCreateTask}
									<div class="pt-1">
										<Inline align="center" justify="between" gap="xs">
											<span class="text-micro leading-tight text-muted-foreground">
												{selectedElementTasks.length > 0
													? t('component.element_tasks_count', {
															count: selectedElementTasks.length
														})
													: t('component.element_no_task')}
											</span>
											<Button variant="brand" onclick={() => onCreateTask?.(item)}>
												<Icon name="lucide:list-plus" class="size-3.5" />
												{t('component.create_bim_task')}
											</Button>
										</Inline>
									</div>
								{/if}

								{#if selectedElementTasks.length > 0}
									<div class="pt-1">
										<Stack gap="xs">
											{#each selectedElementTasks as task (task.id)}
												<Surface tone="subtle" padding="xs" radius="control">
													<button
														type="button"
														class="w-full text-left"
														onclick={() => onOpenTask?.(task.id)}
													>
														<Inline align="center" justify="between" gap="xs">
															<span class="min-w-0 truncate text-xs font-medium text-foreground">
																{task.label}
															</span>
														</Inline>
													</button>
												</Surface>
											{/each}
										</Stack>
									</div>
								{/if}

								{#if propertiesOpen}
									<div class="pt-1" {...propertiesDisclosure.content_attrs()}>
										<Stack gap="xs">
											<p class="text-overline">
												{t('component.selected_element_properties')}
											</p>
											<Surface tone="subtle" padding="xs" radius="control">
												<Scroll
													axis="both"
													name={t('component.selected_element_properties')}
													max="compact"
													class="text-micro leading-snug wrap-break-word"
												>
													<Grid as="dl" tracks="minmax(5rem, 8rem) 1fr" gap="xs" row_gap="xs">
														{#each item.properties as property (property.name)}
															<dt class="text-micro text-muted-foreground">{property.name}</dt>
															<dd class="text-micro text-foreground">{property.value}</dd>
														{/each}
													</Grid>
												</Scroll>
											</Surface>
										</Stack>
									</div>
								{/if}
							</Stack>
						</Surface>
					</div>
				{/if}

				{#if focus}
					<div class="pointer-events-auto max-w-md">
						<Surface tone="popover" padding="xs" radius="control">
							<Inline align="center" justify="between" gap="sm">
								<span class="min-w-0 truncate text-micro text-foreground">
									{t('component.showing_focus_only', { label: focus.label })}
								</span>
								<Button variant="ghost" onclick={() => onClearFocus?.()}>
									{t('component.show_whole_model')}
								</Button>
							</Inline>
						</Surface>
					</div>
				{:else if !selectedItem}
					{#if visibilityActive}
						<div
							class="pointer-events-auto flex items-center gap-2 rounded-control border border-border bg-popover/90 px-2 py-1 text-micro backdrop-blur-xs"
						>
							<Icon name="lucide:eye-off" class="size-3 shrink-0 text-muted-foreground" />
							<span class="tabular-nums text-foreground">
								{t('component.visibility_hidden_count', { count: hiddenIdCount })}
							</span>
							<Button
								variant="ghost"
								class="hit-expand h-6 px-1.5 text-tiny text-primary"
								onclick={showAllAssets}
							>
								{t('component.visibility_show_all')}
							</Button>
						</div>
					{/if}
					{#if normalizedMarkerGroups.length > 0}
						<div
							class="rounded-control border border-border bg-popover/90 px-2 py-1.5 backdrop-blur-xs"
						>
							<Stack gap="xs">
								<p class="text-overline">{t('component.highlights')}</p>
								<ul class="flex flex-col gap-1">
									{#each normalizedMarkerGroups as group (group.label + group.color + group.expressIds.join(','))}
										<li class="flex items-center gap-1.5 text-micro leading-tight text-foreground">
											<span
												class="size-2 shrink-0 rounded-full"
												style={`background-color: ${group.color}`}
												aria-hidden="true"
											></span>
											<span class="min-w-0 truncate">{group.label}</span>
										</li>
									{/each}
								</ul>
							</Stack>
						</div>
					{/if}
				{/if}
			</Stack>
		</Imposter>
	{/if}

	{#if modelBounds && !focus && !selectedItem}
		<Imposter placement="bottom-end" offset="sm" class="viewer-nav-hint pointer-events-none">
			<div
				class="rounded-control border border-border bg-popover/85 px-2 py-1 text-tiny leading-tight text-muted-foreground backdrop-blur-xs"
			>
				{navMode === 'inspect'
					? t('component.nav_hint_inspect')
					: navMode === 'pan'
						? t('component.nav_hint_pan')
						: t('component.nav_hint_orbit')}
			</div>
		</Imposter>
	{/if}
</Bound>

<style>
	@media (hover: none) {
		:global(.viewer-nav-hint) {
			display: none;
		}
	}
</style>
