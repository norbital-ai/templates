<script lang="ts">
	import type { CustomFieldView } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Accordion, Badge, FieldControl, Input, Surface, type UiContext } from '@norbital-ai/ui';
	import { Cluster, Grid, Stack } from '@norbital-ai/ui/layout';
	import * as Predicate from 'effect/Predicate';
	import {
		number,
		optionalText,
		text,
		type Part,
		type Value
	} from '../../../lib/record-editor.svelte';

	let {
		view,
		ctx
	}: {
		view: CustomFieldView<'bim_pin'>;
		ctx: UiContext & Partial<Pick<PageContext, 't'>>;
	} = $props();

	const t = (key: Parameters<PageContext['t']>[0], vars?: Record<string, string | number>) =>
		ctx.t?.(key, vars) ?? key;

	const uid = $props.id();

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

	const hasSpatial = $derived(
		view.value != null &&
			(view.value.x != null ||
				view.value.y != null ||
				view.value.z != null ||
				view.value.camera_x != null ||
				view.value.camera_y != null ||
				view.value.camera_z != null)
	);
	let coordsOpen = $state<string | undefined>(undefined);
	const accordionValue = $derived(coordsOpen ?? (hasSpatial ? 'coords' : ''));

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
			<Grid gap="sm" minimum="compact">
				{#each coreParts as part (part.key)}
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
			<Accordion.Root
				type="single"
				value={accordionValue}
				on_value_change={(next) => {
					coordsOpen = next;
				}}
			>
				<Accordion.Item value="coords">
					<Accordion.Trigger class="py-1.5 text-label text-muted-foreground">
						{t('bim.coordinates_and_camera')}
					</Accordion.Trigger>
					<Accordion.Content>
						<Grid gap="sm" minimum="compact">
							{#each spatialParts as part (part.key)}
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
{/if}
