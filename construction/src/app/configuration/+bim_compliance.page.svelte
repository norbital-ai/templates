<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { AppPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell, Bound, Inline } from '@norbital-ai/ui/layout';
	import { Alert, RecordShell, Spinner, Table, Tabs } from '@norbital-ai/ui';
	import { Effect } from 'effect';

	let { ctx }: { ctx: AppPageContext<'configuration', 'bim_compliance'> } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const editRuleCtx = $derived(ctx.with({ update: ['sop_rules'] }));
	const createSettingCtx = $derived(ctx.with({ create: ['bim_settings'] }));

	const settingsQuery = ctx.query.bim_settings({
		name: 'default',
		order_by: { code: 'asc' },
		limit: 5
	});
	const defaultSetting = $derived.by(() => {
		const rows = settingsQuery.current?.rows ?? [];
		return rows.find((r) => r.code === 'default') ?? rows[0] ?? null;
	});

	const toggleActive = (
		editCtx: NonNullable<typeof editRuleCtx>,
		ids: readonly Id<'sop_rules'>[]
	) =>
		Effect.gen(function* () {
			const rows = (yield* editCtx.query.sop_rules({
				name: 'checks',
				where: { id: { in: [...ids] } },
				limit: ids.length
			})).rows;
			return yield* editCtx.update.sop_rules(
				rows.map((row) => ({
					target: { id: row.id, revision: row.revision },
					set: { active: !row.active }
				}))
			);
		});
</script>

{#snippet rulesTab()}
	<Table
		{ctx}
		of="sop_rules"
		landmark="rules"
		key="config:sop-rules"
		order_by={{ code: 'asc' }}
		page_size={50}
		toolbar={{
			title: false,
			actions: editRuleCtx
				? [
						{
							icon: 'lucide:power',
							name: t('sop_rules.toggle_active'),
							description: t('sop_rules.toggle_active_desc'),
							requires_selection: true,
							run: (ids) => toggleActive(editRuleCtx, ids)
						}
					]
				: []
		}}
		columns={[
			'code',
			'name',
			'authority',
			'severity',
			'scope',
			'metric',
			'threshold_num',
			'threshold_text',
			'clause_ref',
			'active'
		]}
	/>
{/snippet}

{#snippet profileTab()}
	{#if settingsQuery.loading && !settingsQuery.current}
		<Bound size="content" inset>
			<Inline gap="sm" align="center" aria-busy="true">
				<Spinner />
				<span class="text-sm text-muted-foreground">{t('component.loading_summary')}</span>
			</Inline>
		</Bound>
	{:else if settingsQuery.error}
		<Bound size="content" inset>
			<Alert.Root variant="destructive">
				<Alert.Title>{settingsQuery.error.message}</Alert.Title>
			</Alert.Root>
		</Bound>
	{:else if defaultSetting}
		<RecordShell {ctx} of="bim_settings" header={false} mode="view" id={defaultSetting.id} />
	{:else if createSettingCtx}
		<RecordShell
			ctx={createSettingCtx}
			of="bim_settings"
			header={false}
			mode="create"
			values={{ code: 'default' }}
			on_done={() => {}}
		/>
	{/if}
{/snippet}

<AppShell
	icon="lucide:shield-check"
	title={t('bim_compliance.nav_title')}
	description={t('bim_compliance.nav_description')}
	variant="full"
>
	<Tabs
		tabs={[
			{
				name: 'rules',
				title: t('bim_compliance.tab_rules'),
				icon: 'lucide:shield-check',
				body: rulesTab
			},
			{
				name: 'profile',
				title: t('bim_compliance.tab_profile'),
				icon: 'lucide:sliders-horizontal',
				body: profileTab
			}
		]}
	/>
</AppShell>
