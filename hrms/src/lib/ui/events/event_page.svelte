<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { EmptyState } from '@norbital-ai/ui';
	import CompanyScope from '../scopes/company_picker.svelte';
	import type { CompanyScope as CompanyScopeState } from '../scopes/company_scope.svelte.js';

	type EventPageProps = {
		ctx: PageContext;
		scope: CompanyScopeState;
		title: string;
		description: string;
		icon: string;
		children: Snippet<[Id<'entity'>]>;
	};

	/** The company-scoped layout the Workplace cases, Work events and Tasks pages share. */
	let { ctx, scope, title, description, icon, children }: EventPageProps = $props();
</script>

<AppShell {title} {description} {icon}>
	{#snippet actions()}<CompanyScope {ctx} {scope} landmark="company" />{/snippet}
	{#if scope.id === null}{#if !scope.unknown}<EmptyState
				title={ctx.t('app.events.empty_scope')}
			/>{/if}
	{:else}{@render children(scope.id)}{/if}
</AppShell>
