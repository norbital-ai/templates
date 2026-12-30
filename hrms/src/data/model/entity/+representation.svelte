<script lang="ts">
	/**
	 * A company: HR gets the full multi-tab record (`EntityHr`); non-HR staff and kiosks see only the basic
	 * company fields their query exposes, read-only.
	 */
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { Field, Form, RecordShell } from '@norbital-ai/ui';
	import { Grid } from '@norbital-ai/ui/layout';
	import EntityHr from './entity_hr.svelte';

	let { view, ctx }: { view: ModelRecordView<'entity'>; ctx: ModelPageContext<'entity'> } =
		$props();

	const mode = $derived(
		ctx.match({
			hr: ['admin', 'manager', 'entity_hr_controller', 'hr_controller', 'hr_manager', '$approval'],
			limited: ['requester', 'supervisor', 'team_leader'],
			kiosk: ['kiosk']
		})
	);
</script>

{#if mode.kind === 'hr'}
	<EntityHr ctx={mode.ctx} view={view.for(mode.ctx)} />
{:else if mode.kind === 'limited'}
	{@const limView = view.for(mode.ctx)}
	{#if limView.mode !== 'create'}
		<RecordShell ctx={mode.ctx} of="entity" mode="view" id={limView.record.id}>
			<Form
				ctx={mode.ctx}
				of="entity"
				mode="view"
				id={limView.record.id}
				record={limView.record}
				readonly
			>
				{#snippet children()}
					<Grid minimum="compact">
						{#each ['name', 'settings_code', 'time_zone'] as name (name)}<Field
								ctx={mode.ctx}
								{name}
							/>{/each}
					</Grid>
				{/snippet}
			</Form>
		</RecordShell>
	{/if}
{:else}
	{@const kioskView = view.for(mode.ctx)}
	{#if kioskView.mode !== 'create'}
		<RecordShell ctx={mode.ctx} of="entity" mode="view" id={kioskView.record.id}>
			<Form
				ctx={mode.ctx}
				of="entity"
				mode="view"
				id={kioskView.record.id}
				record={kioskView.record}
				readonly
			>
				{#snippet children()}
					<Grid minimum="compact">
						{#each ['name', 'time_zone'] as name (name)}<Field ctx={mode.ctx} {name} />{/each}
					</Grid>
				{/snippet}
			</Form>
		</RecordShell>
	{/if}
{/if}
