<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox, Icon, Tooltip } from '@norbital-ai/ui';
	import type { CompanyScope } from './company_scope.svelte.js';

	/** The legal entity picker in an HR Controller page's header; a list it cannot trust says why on the trigger. */
	let { ctx, scope, landmark }: { ctx: PageContext; scope: CompanyScope; landmark?: string } =
		$props();
</script>

{#snippet failure()}{#if scope.error !== null}<Tooltip text={scope.error}>
			{#snippet trigger({ props })}
				<span
					{...props}
					role="img"
					aria-label={scope.error}
					class="inline-flex shrink-0 text-destructive"
				>
					<Icon name="lucide:triangle-alert" class="size-4" />
				</span>
			{/snippet}
		</Tooltip>{/if}{/snippet}

<div
	class="min-w-0 max-w-56 flex-1 basis-48"
	{@attach ctx.ui.landmarks?.anchor(scope.entities.length ? landmark : undefined)}
>
	<Combobox
		aria-label={ctx.t('component.legal_entity')}
		options={scope.entities.map((company) => ({ value: company.id, label: company.name }))}
		value={scope.id}
		disabled={scope.entities.length === 0}
		invalid={scope.error !== null}
		badge={failure}
		on_change={(next) => next != null && scope.select(next)}
	/>
</div>
