<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { AppPageContext, PageContext } from '@norbital-ai/fuselage/page';
	import { Table, Tabs, toast, type Col, type ColumnsIn, type RowIn } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';

	let { ctx }: { ctx: AppPageContext<'documents', 'documents'> } = $props();
	const t = ctx.t;

	const counts = ctx.query.documents({ name: 'row', aggregate: { count: true, by: 'status' } });
	const counted = (...states: readonly string[]) =>
		(counts.current?.rows ?? [])
			.filter((row) => states.includes(row.key.status))
			.reduce((sum, row) => sum + row.count, 0);

	const LISTS = {
		review: { status: { eq: 'needs_review' } },
		reading: { status: { in: ['reading', 'failed'] } },
		approved: { status: { eq: 'approved' } },
		rejected: { status: { eq: 'rejected' } }
	} as const;
	type ListKey = keyof typeof LISTS;
	const isListKey = (key: string): key is ListKey => key in LISTS;
	let list = $state<ListKey>('review');

	const reviewCtx = $derived(ctx.for('document_review'));

	type Selected = readonly Id<'documents'>[];
	const approve = (ids: Selected, reviewer: PageContext<'document_review'>) =>
		reviewer.query
			.documents({ name: 'row', where: { id: { in: [...ids] } }, limit: ids.length })
			.pipe(
				Effect.flatMap((documents) => {
					const clean = documents.rows.filter(
						(row) => !(row.checks ?? []).some((check) => check.status === 'fail')
					);
					const skipped = documents.rows.length - clean.length;
					if (clean.length === 0) {
						return Effect.sync(() => {
							toast.warning(t('review.approve_none_clean'));
						});
					}
					return reviewer.update
						.documents(clean.map((target) => ({ target, set: { status: 'approved' } })))
						.pipe(
							Effect.tap((outcome) =>
								Effect.sync(() => {
									if (outcome.kind === 'committed' && skipped > 0) {
										toast.info(t('review.approved_partial', { approved: clean.length, skipped }));
									}
								})
							)
						);
				})
			);

	const language = $derived(ctx.locale.startsWith('zh') ? ('zh' as const) : ('en' as const));
	const exportReport = (to: 'pdf' | 'docx') => ({
		icon: 'lucide:file-down',
		name: t(to === 'pdf' ? 'export.pdf' : 'export.word'),
		requires_selection: true as const,
		disabled: (ids: Selected) => (ids.length > 1 ? t('export.one') : null),
		run: ([document]: Selected) => {
			if (document === undefined) return;
			return ctx.sync_control('documents', 'report', {
				mode: 'export',
				to,
				context: { document, language }
			});
		}
	});

	const readErrorColumn: Col<RowIn<'documents'>, ColumnsIn<'documents'>> = {
		field: 'read_error',
		cell: readErrorCell
	};
	const columns = $derived.by((): readonly Col<RowIn<'documents'>, ColumnsIn<'documents'>>[] => {
		switch (list) {
			case 'review':
				return ['title', 'doc_no', 'document_type_id', 'issues', 'created_at'];
			case 'reading':
				return ['title', 'doc_no', 'document_type_id', 'status', readErrorColumn];
			case 'approved':
				return ['title', 'doc_no', 'document_type_id', 'reviewed_by', 'reviewed_at'];
			case 'rejected':
				return ['title', 'doc_no', 'document_type_id', 'reviewed_by', 'review_note'];
		}
	});

	const tabs = $derived([
		{
			name: 'review',
			title: t('list.review'),
			count: counted('needs_review'),
			body: tableBody
		},
		{
			name: 'reading',
			title: t('list.reading'),
			count: counted('reading', 'failed'),
			body: tableBody
		},
		{
			name: 'approved',
			title: t('models.documents.fields.status.approved'),
			body: tableBody
		},
		{
			name: 'rejected',
			title: t('models.documents.fields.status.rejected'),
			body: tableBody
		}
	]);
</script>

{#snippet readErrorCell({ value }: { value: unknown })}
	<span class="truncate">
		{value === 'errors.too_long'
			? t('errors.too_long')
			: typeof value === 'string' && value !== ''
				? value
				: '—'}
	</span>
{/snippet}

{#snippet tableBody()}
	<Table
		{ctx}
		of="documents"
		landmark="documents"
		hidden_where={LISTS[list]}
		order_by={{ doc_no: 'desc' }}
		toolbar={{
			title: false,
			export: false,
			actions: [
				...(reviewCtx !== null && list === 'review'
					? [
							{
								icon: 'lucide:check',
								name: t('review.approve'),
								description: t('review.approve_many'),
								requires_selection: true as const,
								run: (ids: Selected) => approve(ids, reviewCtx)
							}
						]
					: []),
				...(list === 'review' || list === 'reading'
					? [
							{
								icon: 'lucide:scan-text',
								name: t('read.again'),
								description: t('read.again_hint'),
								requires_selection: true as const,
								run: (ids: Selected) =>
									ctx.run(
										'read_document',
										ids.map((document) => ({ document }))
									)
							}
						]
					: []),
				{
					icon: 'lucide:sheet',
					name: t('export.excel'),
					description: t('export.excel_hint'),
					requires_selection: true,
					run: (ids) =>
						ctx.sync_control('documents', 'values', {
							mode: 'export',
							to: 'xlsx',
							context: { documents: ids }
						})
				},
				exportReport('pdf'),
				exportReport('docx')
			]
		}}
		{columns}
	/>
{/snippet}

<AppShell
	variant="full"
	icon="lucide:file-check-2"
	title={t('app.documents.title')}
	description={t('app.documents.description')}
	banner="app-media/documents.webp"
>
	<Tabs
		landmark="status"
		{tabs}
		value={list}
		on_value_change={(next) => {
			if (isListKey(next)) list = next;
		}}
	/>
</AppShell>
