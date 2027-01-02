<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Combobox, Table } from '@norbital-ai/ui';

	let { ctx }: { ctx: AppPageContext<'trade_configuration', 'settlements'> } = $props();

	const scopes = ['active', 'archived', 'all'] as const;
	type SettlementScope = (typeof scopes)[number];
	let scope = $state<SettlementScope>('active');

	const scopeWhere = $derived(
		scope === 'active'
			? { active: { eq: true }, archived: { eq: false } }
			: scope === 'archived'
				? { or: [{ active: { eq: false } }, { archived: { eq: true } }] }
				: {}
	);
	const updateCtx = $derived(ctx.with({ update: { settlements: ['archived'] } }));
</script>

{#snippet scopeControl()}
	<Combobox
		id="settlements-scope"
		aria-label={ctx.t('component.scope_show')}
		class="w-auto"
		searchable={false}
		value={scope}
		options={scopes.map((value) => ({
			value,
			label: ctx.t(`settings.settlements.scope.${value}`)
		}))}
		on_change={(next) => {
			const matched = scopes.find((value) => value === next);
			if (matched) scope = matched;
		}}
	/>
{/snippet}

<AppShell
	icon="lucide:landmark"
	title={ctx.t('section.settlements')}
	description={ctx.t('settings.settlements.description')}
>
	<Table
		{ctx}
		of="settlements"
		where={scopeWhere}
		toolbar={{ title: false, new: false, trailing: scopeControl }}
		order_by="code"
		columns={['code', 'name', 'active', 'archived', 'source_updated_at']}
		actions={updateCtx
			? [
					{
						label: ctx.t('settings.settlements.toggle_archive'),
						run: (row) =>
							updateCtx.update.settlements([
								{
									target: { id: row.id, revision: row.revision },
									set: { archived: !row.archived }
								}
							])
					}
				]
			: []}
	/>
</AppShell>
