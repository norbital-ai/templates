<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { ModelPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		Checkbox,
		Dialog,
		Icon,
		Label,
		PdfPreview,
		SegmentedControl
	} from '@norbital-ai/ui';
	import { Cluster, Inline, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		newestReportTemplateFirst,
		projectReportCatalogRead,
		projectReportReads,
		type ReportKind,
		type ReportLocale
	} from '../../../service/report_document/+service.js';
	import {
		buildProjectReport,
		reportConvertSource,
		ReportUnavailable
	} from '../../../service/report_document/io.js';

	let {
		ctx,
		projectId,
		kind,
		today,
		onClose
	}: {
		ctx: ModelPageContext<'projects'>;
		projectId: Id<'projects'>;
		kind: ReportKind;
		today: string;
		onClose: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const manageTemplatesCtx = $derived(ctx.with({ create: ['report_templates'] }));

	/** What the preview last printed: its name, its template's version, and whether it can carry the company stamp. */
	let printed = $state.raw<{
		readonly title: string;
		readonly filename: string;
		readonly version: string;
		readonly stampable: boolean;
	} | null>(null);
	let locale = $state<ReportLocale>(ctx.locale.toLowerCase().startsWith('zh') ? 'zh' : 'en');
	let includeStamp = $state(true);

	const templatesQuery = $derived(
		ctx.query.report_templates({
			name: 'default',
			where: { kind: { eq: kind }, locale: { eq: locale } },
			limit: 50
		})
	);
	const slot = $derived.by(() => {
		const rows = templatesQuery.current?.rows ?? [];
		return {
			published: [...rows]
				.filter((r) => r.status === 'published')
				.sort(newestReportTemplateFirst)[0],
			draft: [...rows].filter((r) => r.status === 'draft').sort(newestReportTemplateFirst)[0]
		};
	});

	function handleEditTemplate() {
		if (slot.draft) {
			ctx.open('report_templates', slot.draft.id);
			return;
		}
		const from = slot.published;
		ctx.open('report_templates', 'new', {
			values: {
				kind,
				locale,
				...(from
					? {
							title: from.title,
							...(from.standard_ref ? { standard_ref: from.standard_ref } : {}),
							body: from.body,
							...(from.print_layout ? { print_layout: from.print_layout } : {}),
							...(from.letterhead ? { letterhead: from.letterhead } : {}),
							...(from.company_stamp ? { company_stamp: from.company_stamp } : {})
						}
					: {})
			}
		});
	}

	const templateVersion = $derived(`${slot.published?.id}:${slot.published?.revision}`);
	const pdf = $derived.by(() => {
		// a template published or revised meanwhile prints again
		void templateVersion;
		if (templatesQuery.loading) return null;
		const project = projectId;
		const report = kind;
		const language = locale;
		const day = today;
		const stamp = includeStamp;
		return Effect.gen(function* () {
			const reads = projectReportReads(project);
			const answer = yield* Effect.all(
				{
					projects: ctx.query.projects(reads.projects),
					cost_estimates: ctx.query.cost_estimates(reads.cost_estimates),
					adhoc_costs: ctx.query.adhoc_costs(reads.adhoc_costs),
					sustainability_logs: ctx.query.sustainability_logs(reads.sustainability_logs),
					sop_rules: ctx.query.sop_rules(reads.sop_rules),
					report_templates: ctx.query.report_templates(reads.report_templates)
				},
				{ concurrency: 'unbounded' }
			);
			const catalog = yield* ctx.query.item_matrix(projectReportCatalogRead(answer));
			const document = yield* buildProjectReport(answer, catalog, report, language, day);
			const source = yield* reportConvertSource(document, stamp, (asset) =>
				ctx
					.file_bytes(asset)
					.pipe(
						Effect.mapError(
							() => new ReportUnavailable({ message: 'errors.report_layout_unavailable' })
						)
					)
			);
			const bytes = new Uint8Array(yield* ctx.preview_pdf(source, { page: 'A4' }));
			printed = {
				title: document.title,
				filename: document.filename,
				version: document.template_version,
				stampable: document.stamp != null
			};
			return bytes;
		}).pipe(
			Effect.tapError((cause) =>
				cause instanceof ReportUnavailable
					? Effect.void
					: Effect.logError('Report PDF preview failed', cause)
			),
			Effect.mapError(
				({ message }) =>
					new ReportUnavailable({
						message:
							message === 'errors.report_template_unpublished' ||
							message === 'errors.report_template_invalid'
								? t(message)
								: t('reports.unavailable')
					})
			)
		);
	});

	const heading = $derived(
		kind === 'sustainability_report'
			? t('reports.preview_sustainability_title')
			: t('reports.preview_compliance_title')
	);
	const localeOptions = $derived([
		{ value: 'en' as const, label: t('models.report_templates.fields.locale.en') },
		{ value: 'zh' as const, label: t('models.report_templates.fields.locale.zh') }
	]);
</script>

<Dialog.Root
	open
	on_open_change={(open) => {
		if (!open) onClose();
	}}
>
	<Dialog.Content class="max-w-4xl">
		<Dialog.Title>
			{heading}
		</Dialog.Title>
		<Stack gap="md">
			<Cluster align="center" justify="between" gap="sm">
				<Cluster align="center" gap="sm">
					<SegmentedControl
						options={localeOptions}
						value={locale}
						on_change={(next) => (locale = next)}
						label={t('models.report_templates.fields.locale')}
					/>
					{#if printed}
						<Badge variant="outline" class="font-mono text-tiny">
							{t('reports.template_version', { version: printed.version })}
						</Badge>
					{/if}
					{#if printed?.stampable}
						<Inline gap="xs" align="center">
							<Checkbox id="include-report-stamp" bind:checked={includeStamp} />
							<Label for="include-report-stamp">{t('reports.include_company_stamp')}</Label>
						</Inline>
					{/if}
				</Cluster>
				{#if manageTemplatesCtx}
					<Button variant="outline" onclick={handleEditTemplate}>
						<Icon name="lucide:file-pen-line" class="size-3.5" />
						{slot.draft ? t('reports.open_draft_template') : t('reports.update_template')}
					</Button>
				{/if}
			</Cluster>
			<PdfPreview
				source={pdf}
				height="70dvh"
				title={printed?.title ?? heading}
				filename={printed?.filename ?? 'report.pdf'}
			/>
		</Stack>
	</Dialog.Content>
</Dialog.Root>
