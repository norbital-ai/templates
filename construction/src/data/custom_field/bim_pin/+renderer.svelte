<script lang="ts">
	import { id_of, type CustomFieldView } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Accordion,
		Alert,
		Badge,
		Button,
		FieldControl,
		Icon,
		Input,
		Sheet,
		Spinner,
		Surface,
		use_record_controller,
		type UiContext
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import { Option, Schema } from 'effect';
	import * as Predicate from 'effect/Predicate';
	import type { IFCSelectedElement, IFCViewerMarkerGroup } from '../../../lib/viewer/types.js';

	type Entry = string | number | null;
	type Value = { readonly [key: string]: Entry };
	type Part = {
		key: string;
		label: string;
		type?: 'text' | 'number';
		optional?: true;
	};
	const text = (entry: Entry | undefined): string => (entry == null ? '' : String(entry));
	const optionalText = (entry: Entry | undefined): string | null =>
		entry == null || entry === '' ? null : String(entry);
	const number = (entry: Entry | undefined): number | null =>
		typeof entry === 'number' ? entry : null;

	let {
		view,
		ctx
	}: {
		view: CustomFieldView<'bim_pin'>;
		ctx: UiContext & Partial<Pick<PageContext, 't' | 'file_url' | 'with'>>;
	} = $props();

	const t = (key: Parameters<PageContext['t']>[0], vars?: Record<string, string | number>) =>
		ctx.t?.(key, vars) ?? key;

	const projectCtx = $derived(ctx.with?.({ query: { projects: 'row' } }) ?? null);
	const uid = $props.id();
	const controller = use_record_controller();
	const scopedProject = $derived.by(() => {
		const raw = controller?.current?.get('project_id');
		return typeof raw === 'string'
			? Option.getOrNull(Schema.decodeUnknownOption(id_of('projects'))(raw))
			: null;
	});

	let pickerOpen = $state(false);
	const projectQuery = $derived(
		pickerOpen && scopedProject && projectCtx
			? projectCtx.query.projects({ name: 'row', where: { id: { eq: scopedProject } }, limit: 1 })
			: null
	);
	const projectBimFile = $derived(projectQuery?.current?.rows[0]?.bim_file ?? null);
	const projectIfcSrc = $derived(
		projectBimFile && ctx.file_url ? ctx.file_url(projectBimFile) : ''
	);
	const pickerMarkerGroups = $derived<IFCViewerMarkerGroup[]>(
		view.value
			? [
					{
						label: view.value.element_name,
						color: 'var(--color-primary)',
						expressIds: [view.value.express_id]
					}
				]
			: []
	);

	const coreParts: readonly Part[] = $derived([
		{ key: 'express_id', label: t('bim.express_id'), type: 'number' },
		{ key: 'element_name', label: t('bim.element_name') },
		{ key: 'global_id', label: t('bim.global_id'), optional: true }
	]);

	const spatialParts: readonly Part[] = $derived([
		{ key: 'x', label: 'X', type: 'number', optional: true },
		{ key: 'y', label: 'Y', type: 'number', optional: true },
		{ key: 'z', label: 'Z', type: 'number', optional: true },
		{ key: 'camera_x', label: t('bim.camera_x'), type: 'number', optional: true },
		{ key: 'camera_y', label: t('bim.camera_y'), type: 'number', optional: true },
		{ key: 'camera_z', label: t('bim.camera_z'), type: 'number', optional: true }
	]);

	const current: Value | null = $derived(
		view.value
			? {
					express_id: view.value.express_id,
					element_name: view.value.element_name,
					global_id: view.value.global_id ?? null,
					x: view.value.x ?? null,
					y: view.value.y ?? null,
					z: view.value.z ?? null,
					camera_x: view.value.camera_x ?? null,
					camera_y: view.value.camera_y ?? null,
					camera_z: view.value.camera_z ?? null
				}
			: null
	);

	let manualOpen = $state<string>('');

	function change(next: Value | null): void {
		if (view.mode !== 'edit') return;
		if (!next) {
			view.on_change(null);
			return;
		}
		const expressId = number(next['express_id']);
		if (expressId === null) return;
		view.on_change({
			express_id: Math.trunc(expressId),
			element_name: text(next['element_name']),
			global_id: optionalText(next['global_id']),
			x: number(next['x']),
			y: number(next['y']),
			z: number(next['z']),
			camera_x: number(next['camera_x']),
			camera_y: number(next['camera_y']),
			camera_z: number(next['camera_z'])
		});
	}

	function update(part: Part, raw: string): void {
		const allParts = [...coreParts, ...spatialParts];
		const empty = Object.fromEntries(allParts.map((p) => [p.key, p.optional ? null : '']));
		const parsed =
			part.type === 'number'
				? raw === ''
					? null
					: Number.parseFloat(raw)
				: raw || (part.optional ? null : '');
		if (Predicate.isNumber(parsed) && !Number.isFinite(parsed)) return;
		const next = { ...empty, ...current, [part.key]: parsed };
		change(Object.values(next).some((entry) => entry != null && entry !== '') ? next : null);
	}

	function selectElement(element: IFCSelectedElement): void {
		if (view.mode !== 'edit' || view.disabled) return;
		view.on_change({
			express_id: element.expressId,
			element_name: element.title,
			global_id: element.globalId,
			x: element.pin?.x ?? null,
			y: element.pin?.y ?? null,
			z: element.pin?.z ?? null,
			camera_x: element.pin?.camera?.x ?? null,
			camera_y: element.pin?.camera?.y ?? null,
			camera_z: element.pin?.camera?.z ?? null
		});
		pickerOpen = false;
	}
</script>

{#if view.mode === 'show'}
	{#if view.value}
		<Cluster gap="xs" align="center">
			<Badge variant="outline">{`#${view.value.express_id}`}</Badge>
			<span class="text-label">{view.value.element_name}</span>
			{#if view.value.x != null && view.value.y != null && view.value.z != null}
				<span class="text-micro tabular-nums text-muted-foreground">
					{t('bim.pin_coords', { x: view.value.x, y: view.value.y, z: view.value.z })}
				</span>
			{/if}
		</Cluster>
	{:else}
		<span class="text-sm text-muted-foreground">{t('bim.unpinned_issue')}</span>
	{/if}
{:else}
	<Surface tone="subtle" padding="sm" radius="control">
		<Stack gap="sm">
			<Cluster align="center" justify="between" gap="sm">
				{#if view.value}
					<Cluster gap="xs" align="center">
						<Badge variant="outline">{`#${view.value.express_id}`}</Badge>
						<span class="text-label">{view.value.element_name}</span>
					</Cluster>
				{:else}
					<span class="text-sm text-muted-foreground">{t('bim.unpinned_issue')}</span>
				{/if}
				<Cluster gap="xs">
					{#if scopedProject && projectCtx && ctx.file_url}
						<Button variant="outline" disabled={view.disabled} onclick={() => (pickerOpen = true)}>
							<Icon name="lucide:mouse-pointer-click" class="size-3.5" />
							{t('tasks.bim_tag_in_3d')}
						</Button>
					{/if}
					{#if view.value}
						<Button
							size="icon"
							variant="ghost"
							disabled={view.disabled}
							aria-label={t('tasks.bim_clear_tags')}
							hint={t('tasks.bim_clear_tags')}
							onclick={() => view.on_change(null)}
						>
							<Icon name="lucide:x" class="size-3.5" />
						</Button>
					{/if}
				</Cluster>
			</Cluster>
			<Accordion.Root
				type="single"
				value={manualOpen}
				on_value_change={(next) => {
					manualOpen = next;
				}}
			>
				<Accordion.Item value="coords">
					<Accordion.Trigger class="py-1.5 text-label text-muted-foreground">
						{t('bim.coordinates_and_camera')}
					</Accordion.Trigger>
					<Accordion.Content>
						<Grid gap="sm" minimum="compact">
							{#each [...coreParts, ...spatialParts] as part (part.key)}
								<FieldControl id={`${uid}-${part.key}`} label={part.label}>
									<Input
										id={`${uid}-${part.key}`}
										type={part.type ?? 'text'}
										step={part.type === 'number' ? 'any' : undefined}
										value={current?.[part.key] ?? ''}
										disabled={view.disabled}
										oninput={(event) => update(part, event.currentTarget.value)}
									/>
								</FieldControl>
							{/each}
						</Grid>
					</Accordion.Content>
				</Accordion.Item>
			</Accordion.Root>
		</Stack>
	</Surface>

	<Sheet
		open={pickerOpen}
		on_open_change={(open) => !open && (pickerOpen = false)}
		title={t('tasks.bim_picker_title')}
		memory="construction:bim-pin-picker"
	>
		{#if pickerOpen}
			<Bound size="fill" inset>
				{#if projectQuery?.loading && !projectQuery.current}
					<Inline align="center" justify="center" size="fill" aria-busy="true">
						<Spinner />
						<span class="text-xs text-muted-foreground">{t('component.loading_viewer')}</span>
					</Inline>
				{:else if projectBimFile && projectIfcSrc && ctx.t}
					{#await import('../../../lib/viewer/IfcViewer.svelte') then mod}
						<mod.default
							t={ctx.t}
							src={projectIfcSrc}
							alt={projectBimFile.name}
							initialNavMode="inspect"
							markerGroups={pickerMarkerGroups}
							onSelectElement={(el) => {
								if (el) selectElement(el);
							}}
						/>
					{:catch error}
						<Alert.Root variant="destructive">
							<Alert.Title>{String(error)}</Alert.Title>
						</Alert.Root>
					{/await}
				{:else}
					<Alert.Root>
						<Alert.Title>{t('tasks.bim_no_project_model')}</Alert.Title>
					</Alert.Root>
				{/if}
			</Bound>
		{/if}
	</Sheet>
{/if}
