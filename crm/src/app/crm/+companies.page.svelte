<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Alert, Form, Sheet, Table, Tabs } from '@norbital-ai/ui';

	let { ctx }: { ctx: AppPageContext<'crm', 'companies'> } = $props();
	const t = ctx.t;
	let sheet = $state<
		| { readonly kind: 'closed' }
		| { readonly kind: 'import' }
		| { readonly kind: 'enrol'; readonly companies: readonly Id<'companies'>[] }
	>({ kind: 'closed' });
	const close = () => {
		sheet = { kind: 'closed' };
	};
</script>

{#snippet interval({ value }: { value?: number | undefined })}
	{value === undefined
		? '—'
		: value === 1
			? t('companies.daily')
			: t('companies.every_days', { count: value })}
{/snippet}

{#snippet companies()}
	<Table
		{ctx}
		of="companies"
		landmark="companies"
		order_by={{ name: 'asc' }}
		columns={[
			'name',
			'stage',
			'owner',
			'domain',
			'cohort_memberships',
			{ field: 'follow_up_days', cell: interval }
		]}
		toolbar={{
			title: false,
			actions: [
				{
					icon: 'lucide:sparkles',
					name: t('lead.research_sweep'),
					run: (ids: readonly Id<'companies'>[]) =>
						ctx.run('research_lead', ids.length > 0 ? { companies: ids } : {})
				},
				{
					icon: 'lucide:user-round-plus',
					name: t('cohorts.add_to_cohort'),
					requires_selection: true as const,
					run: (ids: readonly Id<'companies'>[]) => {
						sheet = { kind: 'enrol', companies: ids };
					}
				},
				{
					icon: 'lucide:upload',
					name: t('leads.import'),
					run: () => {
						sheet = { kind: 'import' };
					}
				}
			]
		}}
	/>
{/snippet}

{#snippet cohorts()}
	<Table
		{ctx}
		of="cohorts"
		order_by={{ created_at: 'desc' }}
		columns={['name', 'sequence', 'status', 'member_count', 'replied_count', 'meeting_count']}
		toolbar={{ title: false }}
	/>
{/snippet}

<AppShell
	icon="lucide:building-2"
	title={t('companies.title')}
	description={t('companies.description')}
	variant="full"
>
	<Tabs
		tabs={[
			{
				name: 'companies',
				title: t('models.companies.label'),
				icon: 'lucide:building-2',
				body: companies
			},
			{ name: 'cohorts', title: t('cohorts.title'), icon: 'lucide:users-round', body: cohorts }
		]}
	/>
</AppShell>

{#if sheet.kind === 'enrol'}
	{@const enrolling = sheet.companies}
	{#await import('./CohortEnrolSheet.svelte') then { default: CohortEnrolSheet }}
		<CohortEnrolSheet {ctx} companies={enrolling} on_close={close} />
	{:catch}
		<Sheet open on_open_change={(open) => !open && close()} title={t('cohorts.add_to_cohort')}>
			<Alert.Root variant="destructive">
				<Alert.Title>{t('crm.sheet_failed')}</Alert.Title>
			</Alert.Root>
		</Sheet>
	{/await}
{:else if sheet.kind === 'import'}
	<Sheet open on_open_change={(open) => !open && close()} title={t('leads.import')}>
		<Form
			{ctx}
			of={{ automation: 'import_leads' }}
			fields={['file', 'owner']}
			on_outcome={(outcome) => outcome.kind === 'committed' && close()}
		/>
	</Sheet>
{/if}
