<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { attach } from '@norbital-ai/ui/effect';
	import { Badge, Button, Checkbox, Dialog, Icon, Label, open_record } from '@norbital-ai/ui';
	import { Cluster, Inline, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import { FetchHttpClient, HttpClient, HttpClientResponse } from 'effect/http';
	import SegmentedToggle from '../ui/SegmentedToggle.svelte';
	import { openCreate } from '../ui/create-values.js';
	import ReportPdfViewer from './ReportPdfViewer.svelte';
	import {
		buildProjectReport,
		newestReportTemplateFirst,
		projectReportRead,
		reportConvertSource,
		ReportUnavailable,
		type ReportKind,
		type ReportLocale
	} from './report-document.js';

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
		readonly url: string;
		readonly name: string;
	};
	type PreviewState =
		| { readonly status: 'loading' }
		| { readonly status: 'ready'; readonly file: PreviewFile }
		| { readonly status: 'error'; readonly message: string };

	let locale = $state<ReportLocale>(ctx.locale.toLowerCase().startsWith('zh') ? 'zh' : 'en');
	let includeStamp = $state(true);
	let stampAvailable = $state(false);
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
		openCreate('report_templates', {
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
		});
	}

	const loadPdf = attach(() => {
		const activeLocale = locale;
		const stamp = includeStamp;
		const templateRevision = slot.published?.revision ?? 0;
		void templateRevision;
		return Effect.gen(function* () {
			preview = { status: 'loading' };
			const answer = yield* ctx.query(projectReportRead(projectId));
			const document = yield* buildProjectReport(answer, kind, activeLocale, today);
			const source = yield* reportConvertSource(document, stamp, (asset) =>
				HttpClient.get(ctx.file_url(asset)).pipe(
					Effect.flatMap(HttpClientResponse.filterStatusOk),
					Effect.flatMap((response) => response.arrayBuffer),
					Effect.map((bytes) => new Uint8Array(bytes)),
					Effect.mapError(
						() => new ReportUnavailable({ message: 'errors.report_layout_unavailable' })
					),
					Effect.provide(FetchHttpClient.layer)
				)
			);
			const bytes = new Uint8Array(yield* ctx.preview_pdf(source, { page: 'A4' }));
			stampAvailable = document.stamp != null;
			const url = yield* Effect.acquireRelease(
				Effect.sync(() => URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))),
				(u) => Effect.sync(() => URL.revokeObjectURL(u))
			);
			preview = {
				status: 'ready',
				file: {
					title: document.title,
					version: document.template_version,
					url,
					name: document.filename
				}
			};
			yield* Effect.never;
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
						{#if stampAvailable}
							<Inline gap="xs" align="center">
								<Checkbox id="include-report-stamp" bind:checked={includeStamp} />
								<Label for="include-report-stamp">{t('reports.include_company_stamp')}</Label>
							</Inline>
						{/if}
					</Cluster>
					<Cluster align="center" gap="xs">
						{#if canManageTemplates}
							<Button variant="outline" onclick={handleEditTemplate}>
								<Icon name="lucide:file-pen-line" class="size-3.5" />
								{slot.draft ? t('reports.open_draft_template') : t('reports.update_template')}
							</Button>
						{/if}
						{#if preview.status === 'ready'}
							<Button variant="brand" href={preview.file.url} download={preview.file.name}>
								<Icon name="lucide:download" class="size-3.5" />
								{t('reports.export_pdf')}
							</Button>
						{/if}
					</Cluster>
				</Cluster>

				{#if preview.status === 'ready'}
					<ReportPdfViewer {ctx} url={preview.file.url} title={preview.file.title} />
				{:else if preview.status === 'error'}
					<p role="alert" class="text-sm text-destructive">{preview.message}</p>
				{:else}
					<p role="status" class="text-sm text-muted-foreground">{t('reports.preparing_pdf')}</p>
				{/if}
			</Stack>
		</div>
	</Dialog.Content>
</Dialog.Root>
