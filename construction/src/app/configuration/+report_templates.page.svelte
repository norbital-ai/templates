<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		DescriptionHint,
		Spinner,
		Table,
		open_record,
		toast
	} from '@norbital-ai/ui';
	import { fork } from '@norbital-ai/ui/effect';
	import { AppShell, Bound, Inline } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import { newestReportTemplateFirst } from '../../lib/reports/report-document.js';

	let { ctx }: { ctx: PageContext } = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);

	const kinds = ['sustainability_report', 'compliance_report'] as const;
	const locales = ['en', 'zh'] as const;
	type Kind = (typeof kinds)[number];
	type Locale = (typeof locales)[number];

	// Every version's slot fields, never its body or files: a revision reads its source row when it opens.
	const read = ctx.query({
		report_templates: { fields: ['kind', 'locale', 'status', 'version', 'title'] }
	});
	type Template = NonNullable<typeof read.current>['report_templates']['rows'][number];
	const newest = (rows: readonly Template[]) => [...rows].sort(newestReportTemplateFirst)[0];

	const slot = (kind: Kind, locale: Locale) => {
		const rows = (read.current?.report_templates.rows ?? []).filter(
			(row) => row.kind === kind && row.locale === locale
		);
		return {
			current: newest(rows.filter((row) => row.status === 'published')),
			draft: newest(rows.filter((row) => row.status === 'draft'))
		};
	};

	const cases = $derived(
		read.current
			? kinds.flatMap((kind) =>
					locales.map((locale) => {
						const { current, draft } = slot(kind, locale);
						return {
							id: `${kind}:${locale}`,
							kind,
							locale,
							current: current?.title ?? '',
							draft: draft?.version ?? null
						};
					})
				)
			: []
	);
	type Case = (typeof cases)[number];

	const revise = (kind: Kind, locale: Locale, from: Id<'report_templates'> | undefined) =>
		fork(
			Effect.gen(function* () {
				const source =
					from === undefined
						? undefined
						: (yield* ctx.query({
								report_templates: {
									where: { id: { eq: from } },
									fields: [
										'title',
										'standard_ref',
										'body',
										'print_layout',
										'letterhead',
										'company_stamp'
									],
									limit: 1
								}
							})).report_templates.rows[0];
				open_record('report_templates', 'new', {
					values: {
						kind,
						locale,
						...(source
							? {
									title: source.title,
									...(source.standard_ref ? { standard_ref: source.standard_ref } : {}),
									body: source.body,
									...(source.print_layout ? { print_layout: source.print_layout } : {}),
									...(source.letterhead ? { letterhead: source.letterhead } : {}),
									...(source.company_stamp ? { company_stamp: source.company_stamp } : {})
								}
							: {})
					}
				});
			}),
			(error) => toast.error(error.message)
		);
</script>

{#snippet caseName({ row }: { row: Case })}
	<Inline as="span" gap="xs">
		<span class="truncate font-medium">{t(`models.report_templates.fields.kind.${row.kind}`)}</span>
		<DescriptionHint text={t(`reports.when.${row.kind}`)} />
	</Inline>
{/snippet}

{#snippet localeCell({ row }: { row: Case })}
	{t(`models.report_templates.fields.locale.${row.locale}`)}
{/snippet}

{#snippet publishedCell({ row }: { row: Case })}
	{@const { current } = slot(row.kind, row.locale)}
	{#if current}
		{`${current.title} · ${t('reports.template_version', { version: current.version })}`}
	{:else}
		<Badge variant="warning">{t('reports.missing')}</Badge>
	{/if}
{/snippet}

{#snippet draftCell({ row }: { row: Case })}
	{@const { draft } = slot(row.kind, row.locale)}
	{#if draft}
		<Badge variant="outline">{t('reports.draft_badge', { version: draft.version })}</Badge>
	{:else}
		{t('component.no_value')}
	{/if}
{/snippet}

<AppShell
	description={t('reports.nav_description')}
	title={t('reports.nav_title')}
	icon="lucide:file-spreadsheet"
>
	{#if read.loading && !read.current}
		<Bound size="content" inset>
			<Inline gap="sm" align="center" aria-busy="true">
				<Spinner />
				<span class="text-sm text-muted-foreground">{t('component.loading_summary')}</span>
			</Inline>
		</Bound>
	{:else if read.error}
		<Bound size="content" inset>
			<Alert.Root variant="destructive">
				<Alert.Title>{read.error.message}</Alert.Title>
			</Alert.Root>
		</Bound>
	{:else}
		<Table
			{ctx}
			of={cases}
			key="construction:report_templates"
			landmark="templates"
			columns={[
				{ field: 'kind', label: t('models.report_templates.fields.kind'), cell: caseName },
				{ field: 'locale', label: t('models.report_templates.fields.locale'), cell: localeCell },
				{
					field: 'current',
					label: t('models.report_templates.fields.status.published'),
					cell: publishedCell
				},
				{
					field: 'draft',
					label: t('models.report_templates.fields.status.draft'),
					cell: draftCell
				}
			]}
			on_open={(row) => {
				const { current, draft } = slot(row.kind, row.locale);
				if (current) open_record('report_templates', current.id);
				else if (draft) open_record('report_templates', draft.id);
				else revise(row.kind, row.locale, undefined);
			}}
			actions={[
				{
					label: t('reports.revise'),
					run: (row) => {
						const { current, draft } = slot(row.kind, row.locale);
						if (draft) open_record('report_templates', draft.id);
						else revise(row.kind, row.locale, current?.id);
					}
				}
			]}
			toolbar={{ title: false, description: t('reports.page_help'), new: false }}
		/>
	{/if}
</AppShell>
