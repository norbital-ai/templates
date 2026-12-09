<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { EmptyState, RecordShell, Sheet } from '@norbital-ai/ui';
	import CompanyScope from '../scopes/company_picker.svelte';
	import type { CompanyScope as CompanyScopeState } from '../scopes/company_scope.svelte.js';

	type EventPageProps = {
		ctx: PageContext;
		scope: CompanyScopeState;
		title: string;
		description: string;
		icon: string;
		creating?: boolean;
		createOf: 'workplace_case_catalog_entry' | 'work_event';
		children: Snippet<[Id<'entity'>]>;
	};

	/** The company-scoped layout and create sheet the Workplace cases and Work events pages share. */
	let {
		ctx,
		scope,
		title,
		description,
		icon,
		creating = $bindable(false),
		createOf,
		children
	}: EventPageProps = $props();
</script>

<AppShell {title} {description} {icon}>
	{#snippet actions()}<CompanyScope {ctx} {scope} landmark="company" />{/snippet}
	{#if scope.id === null}<EmptyState title={ctx.t('app.events.empty_scope')} />
	{:else}{@render children(scope.id)}{/if}
</AppShell>
{#if creating && scope.id !== null}
	<Sheet open on_open_change={(open) => !open && (creating = false)} {title}>
		<RecordShell
			{ctx}
			of={createOf}
			mode="create"
			values={{ entity_id: scope.id }}
			on_done={() => (creating = false)}
		/>
	</Sheet>
{/if}
