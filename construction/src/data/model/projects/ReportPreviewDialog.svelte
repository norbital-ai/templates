<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { attach } from '@norbital-ai/ui/effect';
	import {
		Badge,
		Button,
		Checkbox,
		Dialog,
		Icon,
		Label,
		open_record,
		PdfPreview
	} from '@norbital-ai/ui';
	import { Cluster, Inline, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import SegmentedToggle from '../../../lib/SegmentedToggle.svelte';
	import {
		buildProjectReport,
		newestReportTemplateFirst,
		projectReportCatalogRead,
		projectReportRead,
		reportConvertSource,
		ReportUnavailable,
		type ReportKind,
		type ReportLocale
	} from '../../../lib/reports/report-document.js';

	let {
		ctx,
		projectId,
		kind,
		today,
		onClose
	}: {
		ctx: PageContext;
		projectId: Id<'projects'>;
		kind: ReportKind;
		today: string;
		onClose: () => void;
	} = $props();

	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const canManageTemplates = $derived(ctx.catalog?.report_templates?.create !== undefined);

	type PreviewFile = {
		readonly title: string;
		readonly version: string;
		readonly bytes: Uint8Array;
		readonly name: string;
	};
	type PreviewState =
		| { readonly status: 'loading' }
		| { readonly status: 'ready'; readonly file: PreviewFile; readonly stamp_available: boolean }
		| { readonly status: 'error'; readonly message: string };

	let locale = $state<ReportLocale>(ctx.locale.toLowerCase().startsWith('zh') ? 'zh' : 'en');
	let includeStamp = $state(true);
	let preview = $state<PreviewState>({ status: 'loading' });

	const templatesQuery = $derived(
		ctx.query({
			report_templates: {
				where: { kind: { eq: kind }, locale: { eq: locale } },
				limit: 50
			}
		})
	);
	const slot = $derived.by(() => {
		const rows = templatesQuery.current?.report_templates.rows ?? [];
		return {
			published: [...rows]
				.filter((r) => r.status === 'published')
				.sort(newestReportTemplateFirst)[0],
			draft: [...rows].filter((r) => r.status === 'draft').sort(newestReportTemplateFirst)[0]
		};
	});

	function handleEditTemplate() {
		if (slot.draft) {
			open_record('report_templates', slot.draft.id);
			return;
		}
		const from = slot.published;
		open_record('report_templates', 'new', {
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

	const loadPdf = attach(() => {
		const activeProjectId = projectId;
		const activeKind = kind;
		const activeToday = today;
		const activeLocale = locale;
		const stamp = includeStamp;
		const publishedId = slot.published?.id;
		const publishedRevision = slot.published?.revision;
		const waitingForTemplates = templatesQuery.loading;
		void publishedId;
		void publishedRevision;
		if (waitingForTemplates) {
			return Effect.sync(() => {
				preview = { status: 'loading' };
			});
		}
		return Effect.gen(function* () {
			preview = { status: 'loading' };
			const answer = yield* ctx.query(projectReportRead(activeProjectId));
			const catalog = yield* ctx.query(projectReportCatalogRead(answer));
			const document = yield* buildProjectReport(
				answer,
				catalog,
				activeKind,
				activeLocale,
				activeToday
			);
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
			preview = {
				status: 'ready',
				file: {
					title: document.title,
					version: document.template_version,
					bytes,
					name: document.filename
				},
				stamp_available: document.stamp != null
			};
		}).pipe(
			Effect.catch((cause) =>
				Effect.gen(function* () {
					if (!(cause instanceof ReportUnavailable)) {
						yield* Effect.logError('Report PDF preview failed', cause);
					}
					const message =
						cause instanceof ReportUnavailable &&
						cause.message === 'errors.report_template_unpublished'
							? t('errors.report_template_unpublished')
							: cause instanceof ReportUnavailable &&
								  cause.message === 'errors.report_template_invalid'
								? t('errors.report_template_invalid')
								: t('reports.unavailable');
					preview = { status: 'error', message };
				})
			)
		);
	});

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
			{kind === 'sustainability_report'
				? t('reports.preview_sustainability_title')
				: t('reports.preview_compliance_title')}
		</Dialog.Title>
		<div {@attach loadPdf}>
			<Stack gap="md">
				<Cluster align="center" justify="between" gap="sm">
					<Cluster align="center" gap="sm">
						<SegmentedToggle
							options={localeOptions}
							value={locale}
							onChange={(next) => (locale = next)}
							label={t('models.report_templates.fields.locale')}
							control={{
								id: 'construction:report-preview-locale',
								label: t('models.report_templates.fields.locale')
							}}
						/>
						{#if preview.status === 'ready'}
							<Badge variant="outline" class="font-mono text-tiny">
								{t('reports.template_version', { version: preview.file.version })}
							</Badge>
						{/if}
						{#if preview.status === 'ready' && preview.stamp_available}
							<Inline gap="xs" align="center">
								<Checkbox id="include-report-stamp" bind:checked={includeStamp} />
								<Label for="include-report-stamp">{t('reports.include_company_stamp')}</Label>
							</Inline>
						{/if}
					</Cluster>
					{#if canManageTemplates}
						<Button variant="outline" onclick={handleEditTemplate}>
							<Icon name="lucide:file-pen-line" class="size-3.5" />
							{slot.draft ? t('reports.open_draft_template') : t('reports.update_template')}
						</Button>
					{/if}
				</Cluster>

				{#if preview.status === 'ready'}
					<PdfPreview
						bytes={preview.file.bytes}
						title={preview.file.title}
						filename={preview.file.name}
						height="70vh"
					/>
				{:else if preview.status === 'error'}
					<p role="alert" class="text-sm text-destructive">{preview.message}</p>
				{:else}
					<p role="status" class="text-sm text-muted-foreground">{t('reports.preparing_pdf')}</p>
				{/if}
			</Stack>
		</div>
	</Dialog.Content>
</Dialog.Root>
