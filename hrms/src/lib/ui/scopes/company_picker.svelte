<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Combobox } from '@norbital-ai/ui';
	import type { CompanyScope } from './company_scope.svelte.js';

	/** The legal entity picker in an HR Controller page's header. */
	let { ctx, scope, landmark }: { ctx: PageContext; scope: CompanyScope; landmark?: string } =
		$props();
</script>

<div class="w-56" {@attach ctx.ui.landmarks?.anchor(scope.entities.length ? landmark : undefined)}>
	<Combobox
		aria-label={ctx.t('component.legal_entity')}
		options={scope.entities.map((company) => ({ value: company.id, label: company.name }))}
		value={scope.id}
		disabled={scope.entities.length === 0}
		on_change={(next) => next != null && scope.select(next)}
	/>
</div>
