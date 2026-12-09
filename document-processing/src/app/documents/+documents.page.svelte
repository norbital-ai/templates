<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { SegmentedControl, Table } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';

	let { ctx }: { ctx: PageContext } = $props();
	const t = ctx.t;

	const counts = ctx.query({ documents: { aggregate: { count: true, by: 'status' } } });
	const counted = (...states: readonly string[]) =>
		(counts.current?.documents.rows ?? [])
			.filter((row) => states.includes(row.key.status))
			.reduce((sum, row) => sum + row.count, 0);

	/** Each list, and the documents in it. One being read is nobody's to review yet. */
	const LISTS = {
		review: { status: { eq: 'needs_review' } },
		reading: { status: { in: ['reading', 'failed'] } },
		approved: { status: { eq: 'approved' } },
		rejected: { status: { eq: 'rejected' } }
	} as const;
	const COLUMNS = {
		review: ['title', 'doc_no', 'document_type_id', 'issues', 'created_at'],
		reading: ['title', 'doc_no', 'document_type_id', 'status', 'read_error'],
		approved: ['title', 'doc_no', 'document_type_id', 'reviewed_by', 'reviewed_at'],
		rejected: ['title', 'doc_no', 'document_type_id', 'reviewed_by', 'review_note']
	} as const;
	let list = $state<keyof typeof LISTS>('review');

	const admin = ctx.actor?.kind === 'member' && ctx.actor.admin;
	const processes = admin || ctx.policies.includes('document_processing');
	const reviews = admin || ctx.policies.includes('document_review');

	type Selected = readonly Id<'documents'>[];
	const approve = (ids: Selected) =>
		ctx
			.query({
				documents: { where: { id: { in: [...ids] } }, fields: ['revision'], limit: ids.length }
			})
			.pipe(
				Effect.flatMap(({ documents }) =>
					ctx.act({
						'documents.update': documents.rows.map((target) => ({
							target,
							set: { status: 'approved' }
						}))
					})
				)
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
</script>

{#snippet lists()}
	<div {@attach ctx.ui.landmarks?.anchor('status')}>
		<SegmentedControl
			label={t('models.documents.fields.status')}
			options={[
				{ value: 'review', label: t('list.review'), count: counted('needs_review') },
				{ value: 'reading', label: t('list.reading'), count: counted('reading', 'failed') },
				{ value: 'approved', label: t('models.documents.fields.status.approved') },
				{ value: 'rejected', label: t('models.documents.fields.status.rejected') }
			]}
			value={list}
			on_change={(next) => (list = next)}
		/>
	</div>
{/snippet}

<AppShell
	icon="lucide:file-check-2"
	title={t('app.documents.title')}
	description={t('app.documents.description')}
	banner="app-media/documents.webp"
>
	<Table
		{ctx}
		of="documents"
		landmark="documents"
		hidden_where={LISTS[list]}
		order_by={{ doc_no: 'desc' }}
		toolbar={{
			title: false,
			export: false,
			controls: lists,
			actions: [
				...(reviews && list === 'review'
					? [
							{
								icon: 'lucide:check',
								name: t('review.approve'),
								description: t('review.approve_many'),
								requires_selection: true as const,
								run: approve
							}
						]
					: []),
				...(processes && (list === 'review' || list === 'reading')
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
		columns={COLUMNS[list]}
	/>
</AppShell>
