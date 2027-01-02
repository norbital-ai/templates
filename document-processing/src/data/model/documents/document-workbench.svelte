<script lang="ts">
	import type { FileRef, Json } from '@norbital-ai/fuselage';
	import {
		file_ref,
		type ModelPageContext,
		type ModelRecordView
	} from '@norbital-ai/fuselage/page';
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
		SegmentedControl,
		Tabs,
		Textarea,
		confirm_action,
		use_act,
		use_record_controller,
		type RecordAction,
		type Value as FieldValue
	} from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { fork } from '@norbital-ai/ui/effect';
	import { Cluster, Grid, Inline, Scroll, Split, Stack } from '@norbital-ai/ui/layout';
	import { Effect, Schema } from 'effect';
	import * as ReadonlyArray from 'effect/Array';
	import * as Predicate from 'effect/Predicate';
	import en from '../../../i18n/+messages.js';
	import zh from '../../../i18n/+zh.messages.js';
	import type { Check } from '../../../service/checks/+service.js';
	import type { Place } from '../../../service/reading/+service.js';
	import { fileName, report, type ReportLanguage } from '../../../service/report/+service.js';
	import { SOURCE_FILE } from '../../../service/source_file/+service.js';
	import { corrected, rowsOf, valuesOf, type Value } from '../../../service/values/+service.js';
	import CheckList from './check-list.svelte';
	import ReadingProgress from './reading-progress.svelte';
	import SourceViewer from './source-viewer.svelte';
	import ValueList from './value-list.svelte';

	let {
		view,
		ctx
	}: {
		view: Exclude<ModelRecordView<'documents'>, { mode: 'create' }>;
		ctx: ModelPageContext<'documents'>;
	} = $props();
	const t = ctx.t;
	const prefix = $props.id();
	const act = use_act(ctx);
	const controller = use_record_controller();
	const processCtx = $derived(ctx.for('document_processing', 'document_review'));
	const reviewCtx = $derived(ctx.for('document_review'));

	const record = $derived(view.record);
	const id = $derived(record.id);
	const detail = $derived(
		ctx.query.documents({ name: 'review', where: { id: { eq: id } }, limit: 1 })
	);
	const loaded = $derived(detail.current?.rows[0] ?? null);
	const type = $derived(loaded?.document_type_id ?? null);
	const sources = $derived(loaded?.sources ?? []);
	const reviewerName = $derived(loaded?.reviewed_by?.name ?? null);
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
	const readErrorText = $derived(
		record.read_error === 'errors.too_long' ? t('errors.too_long') : record.read_error
	);

	const can = $derived(view.capabilities);
	const mayCorrect = $derived(can?.fields['corrections']?.writable === true);
	const mayMark = $derived(can?.fields['places']?.writable === true);
	const moves = $derived(can?.moves['status'] ?? []);

	let pane = $state<0 | 1>(0);
	let tab = $state('checks');
	let selected = $state<string | null>(null);
	let marking = $state<{ readonly path: string; readonly name: string } | null>(null);
	let markable = $state(false);
	let deciding = $state<'approved' | 'rejected' | null>(null);
	let note = $state('');
	let chosenReportLanguage = $state<ReportLanguage | null>(null);
	const reportLanguage = $derived<ReportLanguage>(
		chosenReportLanguage ?? (ctx.locale.startsWith('zh') ? 'zh' : 'en')
	);

	watch(
		() => controller?.current?.mode,
		(mode) => {
			if (mode === 'edit') tab = 'details';
		}
	);

	const target = $derived({ id, revision: record.revision });
	const readAgain = () => {
		if (processCtx === null) return;
		act.run(processCtx.run('read_document', { document: id }));
	};
	const save = (
		set: { corrections?: typeof corrections; places?: readonly Place[] },
		saved: string
	) => {
		if (processCtx === null) return;
		act.run(processCtx.update.documents([{ target, set }]), {
			saved,
			then: () => (marking = null)
		});
	};

	const correct = (value: Value, next: FieldValue) => {
		const listEdit =
			value.line === null ? undefined : corrections.find((one) => one.path === value.sectionKey);
		if (listEdit !== undefined && value.line !== null) {
			const effectiveRows = rowsOf(corrected(record.extracted, corrections), value.sectionKey);
			const fieldKey = value.path.slice(value.path.lastIndexOf('.') + 1);
			const nextRows = effectiveRows.map((row, index) =>
				index === value.line
					? {
							...(Predicate.isObject(row) && !ReadonlyArray.isArray(row) ? row : {}),
							[fieldKey]: next
						}
					: row
			);
			save(
				{
					corrections: [
						...corrections.filter(
							(one) => one.path !== value.sectionKey && !one.path.startsWith(`${value.sectionKey}[`)
						),
						{ path: value.sectionKey, value: nextRows }
					]
				},
				t('values.corrected')
			);
			return;
		}
		save(
			{
				corrections: [
					...corrections.filter((one) => one.path !== value.path),
					{ path: value.path, value: next }
				]
			},
			t('values.corrected')
		);
	};

	const restore = (value: Value) => {
		const listEdit =
			value.line === null ? undefined : corrections.find((one) => one.path === value.sectionKey);
		if (listEdit !== undefined && value.line !== null) {
			const rawRows = rowsOf(record.extracted, value.sectionKey);
			const rawRow = rawRows[value.line];
			const fieldKey = value.path.slice(value.path.lastIndexOf('.') + 1);
			const rawValue =
				rawRow !== undefined && Predicate.isObject(rawRow) && !ReadonlyArray.isArray(rawRow)
					? (rawRow[fieldKey] ?? null)
					: null;
			correct(value, rawValue);
			return;
		}
		save(
			{ corrections: corrections.filter((one) => one.path !== value.path) },
			t('values.restored')
		);
	};

	const shiftPlaces = (
		held: readonly Place[],
		sectionKey: string,
		removedLine: number
	): readonly Place[] => {
		const prefixRe = new RegExp(`^${sectionKey}\\[(\\d+)\\]\\.(.+)$`);
		return held.flatMap((place) => {
			const match = prefixRe.exec(place.path);
			if (match === null) return [place];
			const line = Number(match[1]);
			const fieldKey = match[2];
			if (line === removedLine) return [];
			if (line > removedLine && fieldKey !== undefined)
				return [{ ...place, path: `${sectionKey}[${line - 1}].${fieldKey}` }];
			return [place];
		});
	};

	const changeRows = (
		sectionKey: string,
		nextRows: readonly Json[] | null,
		removedLine?: number
	) => {
		const withoutSection = corrections.filter(
			(one) => one.path !== sectionKey && !one.path.startsWith(`${sectionKey}[`)
		);
		const nextCorrections =
			nextRows === null
				? withoutSection
				: [...withoutSection, { path: sectionKey, value: [...nextRows] }];
		const nextPlaces =
			removedLine === undefined ? undefined : shiftPlaces(places, sectionKey, removedLine);
		save(
			{
				corrections: nextCorrections,
				...(nextPlaces === undefined ? {} : { places: nextPlaces })
			},
			nextRows === null ? t('values.restored') : t('values.lines_updated')
		);
	};

	const isFile = Schema.is(
		Schema.Struct({ id: Schema.String, name: Schema.String, mime: Schema.String })
	);
	function addFiles(next: FieldValue) {
		if (processCtx === null) return;
		const files: FileRef[] = [next].flat().flatMap((one) => (isFile(one) ? [file_ref(one)] : []));
		if (files.length === 0) return;
		act.run(
			processCtx.create.source_files(
				files.map((file) => ({ document_id: id, title: file.name, file }))
			),
			{ saved: t('files.added') }
		);
	}

	const removeFile = (file: (typeof sources)[number]) => {
		const writer = processCtx;
		if (writer === null) return;
		fork(
			confirm_action({
				title: t('files.remove_title', { name: file.title }),
				confirm_label: t('action.delete'),
				destructive: true
			}).pipe(
				Effect.map((yes) => {
					if (yes)
						act.run(writer.delete.source_files([{ target: file }]), {
							saved: t('files.removed')
						});
				})
			)
		);
	};

	const closeDecision = () => {
		deciding = null;
		note = '';
	};

	const decide = (status: 'approved' | 'rejected' | 'needs_review') => {
		if (reviewCtx === null) return;
		act.run(
			reviewCtx.update.documents([
				{ target, set: { status, ...(note.trim() === '' ? {} : { review_note: note.trim() }) } }
			]),
			{
				saved: t(`review.${status}`),
				then: closeDecision
			}
		);
	};
	const approve = () =>
		checks.some((check) => check.status === 'fail') ? (deciding = 'approved') : decide('approved');

	const printed = $derived(
		type === null
			? null
			: ctx.preview_pdf(
					{
						html: report(
							{
								...record,
								type,
								reviewer: reviewerName
							},
							reportLanguage,
							reportLanguage === 'zh' ? zh : en
						)
					},
					{ page: 'A4' }
				)
	);
	let exported = $state<{ readonly sync: 'report' | 'values'; readonly run: string } | null>(null);
	const exportReport = () =>
		act.run(
			ctx.sync_control('documents', 'report', {
				mode: 'export',
				to: 'docx',
				context: { document: id, language: reportLanguage }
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

	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (view.mode !== 'view') return [];
		const list: RecordAction[] = [];
		if (reviewCtx !== null && moves.includes('approved')) {
			list.push({
				key: 'approve',
				icon: 'lucide:check',
				label: t('review.approve'),
				disabled: act.pending,
				run: () => {
					approve();
				}
			});
		}
		if (reviewCtx !== null && closed && moves.includes('needs_review')) {
			list.push({
				key: 'reopen',
				icon: 'lucide:rotate-ccw',
				label: t('review.reopen'),
				disabled: act.pending,
				run: () => decide('needs_review')
			});
		}
		if (processCtx !== null && mayCorrect && record.status === 'needs_review') {
			list.push({
				key: 'read-again',
				icon: 'lucide:scan-text',
				label: t('read.again'),
				disabled: act.pending,
				confirm: {
					title: t('read.again_title'),
					body: t('read.again_hint'),
					confirm_label: t('read.again')
				},
				run: readAgain
			});
		}
		if (reviewCtx !== null && moves.includes('rejected')) {
			list.push({
				key: 'reject',
				icon: 'lucide:ban',
				label: t('review.reject'),
				group: 'danger',
				destructive: true,
				disabled: act.pending,
				run: () => {
					deciding = 'rejected';
				}
			});
		}
		return list;
	});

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
	<Scroll name={t('tab.checks')} size="fill">
		<CheckList
			{ctx}
			{checks}
			{places}
			rules={type?.rules ?? []}
			sections={type?.sections ?? null}
			extracted={record.extracted}
			{corrections}
			{selected}
			on_select={(check) => {
				selected = pathOf(check);
				pane = 0;
			}}
			on_select_path={(path) => {
				selected = path;
				if (places.some((one) => one.path === path)) pane = 0;
			}}
		/>
	</Scroll>
{/snippet}

{#snippet valuesTab()}
	<Scroll name={t('tab.values')} size="fill">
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
			on_show_place={() => (pane = 0)}
			on_correct={mayCorrect ? correct : null}
			on_restore={mayCorrect ? restore : null}
			on_change_rows={mayCorrect ? changeRows : null}
			on_mark={mayMark && markable
				? (value) => {
						const next =
							marking?.path === value.path ? null : { path: value.path, name: value.field.title };
						marking = next;
						if (next !== null) pane = 0;
					}
				: null}
		/>
	</Scroll>
{/snippet}

{#snippet reportTab()}
	<Scroll name={t('tab.report')} size="fill">
		<Stack gap="sm">
			<Cluster gap="sm" align="center" justify="between">
				<SegmentedControl
					label={t('report.language')}
					options={[
						{ value: 'en', label: t('report.en') },
						{ value: 'zh', label: t('report.zh') }
					]}
					value={reportLanguage}
					on_change={(next) => (chosenReportLanguage = next)}
				/>
				<Cluster gap="sm" align="center">
					<Button variant="outline" disabled={act.pending} onclick={exportReport}>
						<Icon name="lucide:file-text" class="size-4" />{t('export.word')}
					</Button>
					<Button variant="outline" disabled={act.pending} onclick={exportValues}>
						<Icon name="lucide:sheet" class="size-4" />{t('export.excel')}
					</Button>
				</Cluster>
			</Cluster>
			<PdfPreview
				source={printed}
				title={t('tab.report')}
				filename={`${fileName(record)}.pdf`}
				height="min(44rem, calc(100dvh - 18rem))"
			/>
			{#if exported !== null}
				<RunStatus
					{ctx}
					automation={`documents.sync.${exported.sync}`}
					run={exported.run}
					title={t(exported.sync === 'report' ? 'export.word' : 'export.excel')}
					download
				/>
			{/if}
		</Stack>
	</Scroll>
{/snippet}

{#snippet detailsTab()}
	<Form {ctx} of="documents" mode="update" {id} size="content">
		{#snippet children()}
			<Grid minimum="compact" align="start">
				<Field {ctx} name="title" />
				<Field {ctx} name="doc_no" readonly />
				<Field {ctx} name="document_type_id" readonly />
				<Field {ctx} name="status" readonly />
			</Grid>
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
	{#if processCtx !== null && mayMark && !closed}
		<Inline gap="xs" align="center" class="shrink-0">
			{#if file !== undefined}
				<Button
					variant="ghost"
					size="icon"
					disabled={act.pending || sources.length <= 1}
					aria-label={t('files.remove')}
					hint={t('files.remove')}
					onclick={() => removeFile(file)}
				>
					<Icon name="lucide:trash-2" class="size-4" />
				</Button>
			{/if}
			<FileInput
				ctx={processCtx}
				name="source_files.file"
				kind={{ ...SOURCE_FILE, many: true }}
				value={[]}
				on_change={addFiles}
				disabled={act.pending}
			/>
		</Inline>
	{/if}
{/snippet}

<RecordShell
	{ctx}
	of="documents"
	{id}
	subtitle={record.title === null
		? ['document_type_id', 'status']
		: ['doc_no', 'document_type_id', 'status']}
	record_actions={recordActions}
	{...closed ? { lock: t('review.closed') } : {}}
>
	{#snippet children()}
		<Split
			ratio="half"
			collapse="switch"
			size="fill"
			bind:active={pane}
			switch_labels={[t('viewer.files'), t('tab.review')]}
			switch_badges={[marking !== null || selected !== null, record.issues > 0]}
		>
			{#snippet start()}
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
					on_cancel_mark={() => (marking = null)}
					on_select={(path) => {
						selected = path;
						tab = path.startsWith('check:') ? 'checks' : 'values';
						pane = 1;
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
			{/snippet}
			{#snippet end()}
				{#if record.status === 'reading'}
					<ReadingProgress {ctx} document={id} on_again={mayCorrect ? readAgain : null} />
				{:else if record.status === 'failed'}
					<EmptyState
						title={t('read.failed')}
						hint={readErrorText ?? t('read.no_answer')}
						icon="alert"
						tone="danger"
						size="fill"
					>
						<Stack gap="sm" align="center">
							{#if readErrorText !== null}<p class="text-meta">{t('read.failed_hint')}</p>{/if}
							{#if mayCorrect && sources.length > 0}
								<Button disabled={act.pending} onclick={readAgain}>{t('read.again')}</Button>
							{/if}
						</Stack>
					</EmptyState>
				{:else}
					<Tabs {tabs} value={tab} on_value_change={(next) => (tab = next)} />
				{/if}
			{/snippet}
		</Split>
	{/snippet}
</RecordShell>

<Dialog.Root
	open={deciding !== null}
	on_open_change={(open) => {
		if (!open) closeDecision();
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
			<Button variant="outline" onclick={closeDecision}>{t('action.cancel')}</Button>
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
