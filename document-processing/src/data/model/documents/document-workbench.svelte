<!--
@component
A document: its files on one side; on the other its checks, its values, the report and its details. While it is read,
the other side shows how far the reading is.
-->
<script lang="ts">
	import type { FileRef } from '@norbital-ai/fuselage';
	import { file_ref, type PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Dialog,
		EmptyState,
		Field,
		FieldControl,
		FileInput,
		Form,
		Icon,
		PdfPreview,
		RecordShell,
		RunStatus,
		Section,
		Tabs,
		Textarea,
		confirm_action,
		use_act,
		use_record_controller,
		type RecordView,
		type Value as FieldValue
	} from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { fork } from '@norbital-ai/ui/effect';
	import { Cluster, Grid, Stack } from '@norbital-ai/ui/layout';
	import { Effect, Schema } from 'effect';
	import type { Check } from '../../../lib/checks.js';
	import type { Place } from '../../../lib/reading.js';
	import { report, fileName } from '../../../lib/report.js';
	import { SOURCE_FILE } from '../../../lib/source-file.js';
	import { valuesOf, type Value } from '../../../lib/values.js';
	import CheckList from './check-list.svelte';
	import ReadingProgress from './reading-progress.svelte';
	import SourceViewer from './source-viewer.svelte';
	import ValueList from './value-list.svelte';

	let {
		view,
		ctx
	}: { view: Exclude<RecordView<'documents'>, { mode: 'create' }>; ctx: PageContext } = $props();
	const t = ctx.t;
	const prefix = $props.id();
	const act = use_act(ctx);
	const controller = use_record_controller();

	const record = $derived(view.record);
	const id = $derived(record.id);
	const typeId = $derived(record.document_type_id);
	const reviewerId = $derived(record.reviewed_by);
	const about = $derived(
		ctx.query({
			document_types: {
				where: { id: { eq: typeId } },
				fields: ['title', 'sections', 'rules'],
				limit: 1
			},
			source_files: {
				where: { document_id: { eq: id } },
				fields: ['revision', 'title', 'file'],
				order_by: { id: 'asc' },
				limit: 100
			}
		})
	);
	const reviewer = $derived(
		reviewerId === null
			? null
			: ctx.query({
					sys_user: {
						output: 'directory',
						where: { id: { eq: reviewerId } },
						fields: ['name'],
						limit: 1
					}
				})
	);
	const type = $derived(about.current?.document_types.rows[0] ?? null);
	const sources = $derived(about.current?.source_files.rows ?? []);
	const places = $derived(record.places ?? []);
	const checks = $derived(record.checks ?? []);
	const corrections = $derived(record.corrections ?? []);
	const failed = $derived(
		new Set(
			checks.flatMap((check) => {
				const path = check.kind === 'semantic' ? `check:${check.name}` : check.path;
				return check.status === 'pass' || path == null ? [] : [path];
			})
		)
	);
	const values = $derived(
		new Map(
			valuesOf(type?.sections ?? null, record.extracted).map(({ path, value }) => [path, value])
		)
	);
	const closed = $derived(record.status === 'approved' || record.status === 'rejected');

	const can = $derived(view.capabilities);
	const mayCorrect = $derived(can?.fields['corrections']?.writable === true);
	const mayMark = $derived(can?.fields['places']?.writable === true);
	const moves = $derived(can?.moves['status'] ?? []);

	let tab = $state('checks');
	let selected = $state<string | null>(null);
	let marking = $state<{ readonly path: string; readonly name: string } | null>(null);
	let markable = $state(false);
	let deciding = $state<'approved' | 'rejected' | null>(null);
	let note = $state('');

	// Edit, in the record's footer, is for what the Details tab holds
	watch(
		() => controller?.current?.mode,
		(mode) => {
			if (mode === 'edit') tab = 'details';
		}
	);

	const target = $derived({ id, revision: record.revision });
	const readAgain = () => act.run(ctx.run('read_document', { document: id }));
	const save = (
		set: { corrections?: typeof corrections; places?: readonly Place[] },
		saved: string
	) =>
		act.run(ctx.act({ 'documents.update': [{ target, set }] }), {
			saved,
			then: () => (marking = null)
		});
	const correct = (value: Value, next: FieldValue) =>
		save(
			{
				corrections: [
					...corrections.filter((one) => one.path !== value.path),
					{ path: value.path, value: next }
				]
			},
			t('values.corrected')
		);
	const restore = (value: Value) =>
		save(
			{ corrections: corrections.filter((one) => one.path !== value.path) },
			t('values.restored')
		);

	const isFile = Schema.is(
		Schema.Struct({ id: Schema.String, name: Schema.String, mime: Schema.String })
	);
	function addFiles(next: FieldValue) {
		const files: FileRef[] = [next].flat().flatMap((one) => (isFile(one) ? [file_ref(one)] : []));
		if (files.length === 0) return;
		act.run(
			ctx.act({
				'source_files.create': files.map((file) => ({ document_id: id, title: file.name, file }))
			}),
			{ saved: t('files.added') }
		);
	}

	const removeFile = (file: (typeof sources)[number]) =>
		fork(
			confirm_action({
				title: t('files.remove_title', { name: file.title }),
				confirm_label: t('action.delete'),
				destructive: true
			}).pipe(
				Effect.map((yes) => {
					if (yes)
						act.run(ctx.act({ 'source_files.delete': [{ target: file }] }), {
							saved: t('files.removed')
						});
				})
			)
		);

	const decide = (status: 'approved' | 'rejected' | 'needs_review') =>
		act.run(
			ctx.act({
				'documents.update': [
					{ target, set: { status, ...(note.trim() === '' ? {} : { review_note: note.trim() }) } }
				]
			}),
			{
				saved: t(`review.${status}`),
				then: () => {
					deciding = null;
					note = '';
				}
			}
		);
	const approve = () =>
		checks.some((check) => check.status === 'fail') ? (deciding = 'approved') : decide('approved');

	const language = $derived(ctx.locale.startsWith('zh') ? ('zh' as const) : ('en' as const));
	const printed = $derived(
		type === null
			? null
			: ctx.preview_pdf(
					{
						html: report(
							{
								...record,
								type,
								reviewer: reviewer?.current?.sys_user.rows[0]?.name ?? null
							},
							language
						)
					},
					{ page: 'A4' }
				)
	);
	/** The export last started, shown until the person leaves; its file downloads as it ends. */
	let exported = $state<{ readonly sync: 'report' | 'values'; readonly run: string } | null>(null);
	const exportReport = () =>
		act.run(
			ctx.sync_control('documents', 'report', {
				mode: 'export',
				to: 'docx',
				context: { document: id, language }
			}),
			{ then: ({ output }) => (exported = { sync: 'report', run: output.id }) }
		);
	const exportValues = () =>
		act.run(
			ctx.sync_control('documents', 'values', {
				mode: 'export',
				to: 'xlsx',
				context: { documents: [id] }
			}),
			{ then: ({ output }) => (exported = { sync: 'values', run: output.id }) }
		);
	const confirmReading = () =>
		fork(
			confirm_action({
				title: t('read.again_title'),
				body: t('read.again_hint'),
				confirm_label: t('read.again')
			}).pipe(
				Effect.map((yes) => {
					if (yes) readAgain();
				})
			)
		);

	const tabs = $derived([
		{
			name: 'checks',
			title: t('tab.checks'),
			...(record.issues > 0 ? { count: record.issues } : {}),
			body: checksTab
		},
		{ name: 'values', title: t('tab.values'), body: valuesTab },
		{ name: 'report', title: t('tab.report'), body: reportTab },
		{
			name: 'details',
			title: t('tab.details'),
			keep_alive: true as const,
			body: detailsTab
		}
	]);

	const pathOf = (check: Check) =>
		check.kind === 'semantic' ? `check:${check.name}` : (check.path ?? null);
</script>

{#snippet checksTab()}
	<CheckList
		{ctx}
		{checks}
		{places}
		rules={type?.rules ?? []}
		sections={type?.sections ?? null}
		extracted={record.extracted}
		{corrections}
		{selected}
		on_select={(check) => (selected = pathOf(check))}
		on_select_path={(path) => (selected = path)}
	/>
{/snippet}

{#snippet valuesTab()}
	<ValueList
		{ctx}
		sections={type?.sections ?? null}
		extracted={record.extracted}
		{corrections}
		{places}
		{failed}
		{selected}
		marking={marking?.path ?? null}
		pending={act.pending}
		on_select={(path) => {
			selected = path;
			marking = null;
		}}
		on_correct={mayCorrect ? correct : null}
		on_restore={mayCorrect ? restore : null}
		on_mark={mayMark && markable
			? (value) =>
					(marking =
						marking?.path === value.path ? null : { path: value.path, name: value.field.title })
			: null}
	/>
{/snippet}

{#snippet reportTab()}
	<Stack gap="sm">
		<Cluster gap="sm">
			<Button variant="outline" disabled={act.pending} onclick={exportReport}>
				<Icon name="lucide:file-text" class="size-4" />{t('export.word')}
			</Button>
			<Button variant="outline" disabled={act.pending} onclick={exportValues}>
				<Icon name="lucide:sheet" class="size-4" />{t('export.excel')}
			</Button>
		</Cluster>
		{#if exported !== null}
			<RunStatus
				{ctx}
				automation={`documents.sync.${exported.sync}`}
				run={exported.run}
				title={t(exported.sync === 'report' ? 'export.word' : 'export.excel')}
				download
			/>
		{/if}
		<PdfPreview
			source={printed}
			title={t('tab.report')}
			filename={`${fileName(record)}.pdf`}
			height="min(44rem, calc(100dvh - 18rem))"
		/>
	</Stack>
{/snippet}

{#snippet detailsTab()}
	<Form {ctx} of="documents" mode="update" {id} size="content">
		{#snippet children()}
			<Section icon="lucide:info" name="details" title={t('tab.details')} first>
				<Grid minimum="compact" align="start">
					<Field {ctx} name="title" />
				</Grid>
			</Section>
			{#if record.reviewed_at !== null}
				<Section icon="lucide:badge-check" name="review" title={t('review.title')}>
					<Grid minimum="compact" align="start">
						<Field {ctx} name="reviewed_by" readonly />
						<Field {ctx} name="reviewed_at" readonly />
						<Field {ctx} name="review_note" readonly />
					</Grid>
				</Section>
			{/if}
		{/snippet}
	</Form>
{/snippet}

{#snippet fileActions(shown: { readonly id: string } | null)}
	{@const file = sources.find((one) => one.id === shown?.id)}
	{#if mayMark && !closed}
		{#if file !== undefined}
			<Button
				variant="ghost"
				size="icon"
				disabled={act.pending}
				aria-label={t('files.remove')}
				onclick={() => removeFile(file)}
			>
				<Icon name="lucide:trash-2" class="size-4" />
			</Button>
		{/if}
		<FileInput
			{ctx}
			name="source_files.file"
			kind={{ ...SOURCE_FILE, many: true }}
			value={[]}
			on_change={addFiles}
			disabled={act.pending}
		/>
	{/if}
{/snippet}

{#snippet footerActions()}
	{#if view.mode === 'view'}
		{#if mayCorrect && record.status === 'needs_review'}
			<Button variant="ghost" disabled={act.pending} onclick={confirmReading}>
				{t('read.again')}
			</Button>
		{/if}
		{#if moves.includes('rejected')}
			<Button variant="outline" disabled={act.pending} onclick={() => (deciding = 'rejected')}>
				{t('review.reject')}
			</Button>
		{/if}
		{#if closed && moves.includes('needs_review')}
			<Button variant="outline" disabled={act.pending} onclick={() => decide('needs_review')}>
				{t('review.reopen')}
			</Button>
		{/if}
		{#if moves.includes('approved')}
			<Button variant="brand" disabled={act.pending} onclick={approve}>
				<Icon name="lucide:check" class="size-4" />
				{t('review.approve')}
			</Button>
		{/if}
	{/if}
{/snippet}

<RecordShell
	{ctx}
	of="documents"
	{id}
	subtitle={record.title === null
		? ['document_type_id', 'status']
		: ['doc_no', 'document_type_id', 'status']}
	footer_actions={footerActions}
	{...closed ? { lock: t('review.closed') } : {}}
>
	{#snippet children()}
		<div
			class="@container grid size-full min-h-0 grid-rows-[minmax(14rem,2fr)_minmax(0,3fr)] gap-4 @xl:grid-cols-2 @xl:grid-rows-1"
		>
			<SourceViewer
				{ctx}
				{sources}
				{places}
				{values}
				{failed}
				{selected}
				marking={marking?.name ?? null}
				bind:markable
				actions={fileActions}
				on_select={(path) => {
					selected = path;
					tab = path.startsWith('check:') ? 'checks' : 'values';
				}}
				on_mark={(spot) => {
					const path = marking?.path;
					if (path === undefined) return;
					save(
						{
							places: [
								...places.filter((place) => place.path !== path),
								{ path, ...spot, by: 'person' }
							]
						},
						t('values.marked')
					);
				}}
			/>
			<div class="flex min-h-0 min-w-0 flex-col">
				{#if record.status === 'reading'}
					<ReadingProgress {ctx} document={id} on_again={mayCorrect ? readAgain : null} />
				{:else if record.status === 'failed'}
					<EmptyState
						title={t('read.failed')}
						hint={record.read_error ?? t('read.no_answer')}
						icon="alert"
						tone="danger"
						size="fill"
					>
						<Stack gap="sm" align="center">
							{#if record.read_error !== null}<p class="text-meta">{t('read.failed_hint')}</p>{/if}
							{#if mayCorrect && sources.length > 0}
								<Button disabled={act.pending} onclick={readAgain}>{t('read.again')}</Button>
							{/if}
						</Stack>
					</EmptyState>
				{:else}
					<Tabs {tabs} value={tab} on_value_change={(next) => (tab = next)} />
				{/if}
			</div>
		</div>
	{/snippet}
</RecordShell>

<Dialog.Root
	open={deciding !== null}
	on_open_change={(open) => {
		if (!open) deciding = null;
	}}
>
	<Dialog.Content class="max-w-md">
		<Dialog.Header>
			<Dialog.Title>
				{deciding === 'rejected' ? t('review.reject_title') : t('review.approve_title')}
			</Dialog.Title>
			<Dialog.Description>
				{deciding === 'rejected' ? t('review.reject_hint') : t('review.approve_hint')}
			</Dialog.Description>
		</Dialog.Header>
		<FieldControl id={`${prefix}-note`} label={t('models.documents.fields.review_note')} required>
			<Textarea id={`${prefix}-note`} bind:value={note} />
		</FieldControl>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (deciding = null)}>{t('action.cancel')}</Button>
			<Button
				disabled={act.pending || note.trim() === ''}
				onclick={() => {
					if (deciding !== null) decide(deciding);
				}}
			>
				{deciding === 'rejected' ? t('review.reject') : t('review.approve')}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
