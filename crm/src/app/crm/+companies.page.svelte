<script lang="ts">
	import { watch } from '@norbital-ai/ui/behaviors';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { AppShell, Scroll } from '@norbital-ai/ui/layout';
	import { Alert, toast, Form, Sheet, Table, Tabs } from '@norbital-ai/ui';
	import DocumentView from '../../lib/DocumentView.svelte';
	import { LATEST_VERSIONS, latestWhere } from '../../lib/documents.js';

	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;
	let sheet = $state<
		| { readonly kind: 'closed' }
		| { readonly kind: 'import' }
		| { readonly kind: 'export'; readonly company: Id<'companies'>; readonly key: string }
		| { readonly kind: 'enrol'; readonly companies: readonly Id<'companies'>[] }
	>({ kind: 'closed' });
	const close = () => {
		sheet = { kind: 'closed' };
	};

	const versions = ctx.query({
		template_documents: {
			where: { kind: { eq: 'document' }, scope: { eq: 'company' } },
			aggregate: LATEST_VERSIONS
		}
	});
	const latest = $derived(latestWhere(versions.current?.template_documents.rows ?? []));
	const catalogue = $derived.by(() => {
		if (latest === null) return null;
		// fuselage-check:allow page-read-waterfall -- no read answers each key's latest row, so the titles wait for the versions
		return ctx.query({
			// fuselage-check:allow page-read-limit -- the where names one row per key
			template_documents: { where: latest, fields: ['title', 'key', 'version'] }
		});
	});
	const catalogueError = $derived(versions.error ?? catalogue?.error);
	const exportTemplates = $derived(
		catalogueError ? [] : (catalogue?.current?.template_documents.rows ?? [])
	);
	watch(
		() => Boolean(catalogueError),
		(message) => {
			if (!message) return;
			const id = toast.error(t('documents.preview_failed'));
			return () => toast.dismiss(id);
		}
	);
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
				},
				...exportTemplates.map((template) => ({
					icon: 'lucide:file-down',
					name: t('documents.export_named', { title: template.title }),
					requires_selection: true as const,
					disabled: (ids: readonly Id<'companies'>[]) =>
						ids.length === 1 ? null : t('crm.select_one_company'),
					run: (ids: readonly Id<'companies'>[]) => {
						const company = ids[0];
						if (company === undefined) return;
						sheet = { kind: 'export', company, key: template.key };
					}
				}))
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

{#if sheet.kind === 'export'}
	{@const { company, key } = sheet}
	<Sheet
		open
		on_open_change={(open) => !open && close()}
		title={exportTemplates.find((template) => template.key === key)?.title ??
			t('customer.documents')}
	>
		<Scroll name="document" size="fill" inset>
			<DocumentView {ctx} {company} templateKey={key} />
		</Scroll>
	</Sheet>
{:else if sheet.kind === 'enrol'}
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
		<Form {ctx} of={{ automation: 'import_leads' }} fields={['file', 'owner']} />
	</Sheet>
{/if}
