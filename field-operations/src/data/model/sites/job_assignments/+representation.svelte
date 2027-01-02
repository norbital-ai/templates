<script lang="ts">
	import {
		file_ref,
		type ModelPageContext,
		type ModelRecordView
	} from '@norbital-ai/fuselage/page';
	import type { FileRef, Id } from '@norbital-ai/fuselage';
	import { watch } from '@norbital-ai/ui/behaviors';
	import {
		type FieldEditor,
		type FieldView,
		type FormState,
		type RecordAction,
		type Value,
		Badge,
		Button,
		Field,
		FileInput,
		Form,
		Icon,
		Input,
		Picker,
		RecordShell,
		Section,
		SegmentedControl,
		Sheet,
		Spinner,
		SteadyLabel,
		Surface,
		use_act
	} from '@norbital-ai/ui';
	import { Bound, Cluster, Column, Grid, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { Array as Arr, Option, Schema } from 'effect';
	import Conversation from '../../../../lib/conversation.svelte';
	import SuspicionPanel from '../../../../lib/suspicion-panel.svelte';

	type AssignMode = 'member' | 'contact';

	const StoredFileSchema = Schema.Struct({
		id: Schema.String,
		name: Schema.String,
		mime: Schema.String,
		size: Schema.optionalKey(Schema.Number)
	});

	const PHOTO_UPLOAD_KIND = {
		kind: 'file',
		accept: ['image/jpeg', 'image/png', 'image/heic', 'image/heif'],
		max: '5MiB',
		many: true
	} as const;

	const textOf = (value: Value): string => (typeof value === 'string' ? value : '');
	const idTextOf = (value: Value): string | null =>
		typeof value === 'string' && value !== '' ? value : null;

	let {
		ctx,
		view
	}: {
		ctx: ModelPageContext<'job_assignments'>;
		view: ModelRecordView<'job_assignments'>;
	} = $props();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const id = $derived(record?.id);
	const controllerCtx = $derived(ctx.for('field_ops_controller'));
	const controllerView = $derived(controllerCtx !== null ? view.for(controllerCtx) : null);
	const controllerRecord = $derived(
		controllerView !== null && controllerView.mode !== 'create' ? controllerView.record : null
	);
	const talkCtx = $derived(ctx.for('field_ops_controller', 'field_ops_contractor'));
	const uploadCtx = $derived(
		ctx.with({ create: { photo_evidence: ['job_assignment_id', 'photo'] } })
	);
	const defaultAssignMode = $derived<AssignMode>(
		controllerRecord != null &&
			controllerRecord.assignee_user_id == null &&
			(controllerRecord.assignee_contact?.trim() ?? '') !== ''
			? 'contact'
			: 'member'
	);
	let assignModeOverride = $state<AssignMode | null>(null);
	watch(
		() => record?.id,
		() => {
			assignModeOverride = null;
		}
	);
	const assignMode = $derived<AssignMode>(assignModeOverride ?? defaultAssignMode);

	const open = $derived(
		id == null || controllerCtx === null
			? null
			: controllerCtx.query.suspicious_activity_logs({
					name: 'row',
					where: { job_assignment_id: { eq: id }, status: { eq: 'open' } },
					limit: 1
				})
	);
	const finding = $derived(open?.current?.rows[0]);
	let addingSiteFor = $state<FormState | null>(null);
	let uploadingPhotos = $state(false);
	let stagedPhotos = $state<FileRef[]>([]);
	let bytesUploading = $state(false);
	const photoUploadAct = use_act(ctx);
	let opened = $state<{ name: string; url: string; original_url?: string } | null>(null);
	const show = (photo: { name: string; url: string; original_url?: string }) => (opened = photo);

	const uploadReadyLabel = $derived(
		stagedPhotos.length === 0
			? t('component.upload_photo_evidence')
			: stagedPhotos.length === 1
				? t('component.upload_photos_one')
				: t('component.upload_photos_many', { count: stagedPhotos.length })
	);

	function handleStagedPhotos(next: Value): void {
		const rawList = Arr.isArray(next) ? next : next == null ? [] : [next];
		const files: FileRef[] = [];
		for (const candidate of rawList) {
			const decoded = Option.getOrUndefined(
				Schema.decodeUnknownOption(StoredFileSchema)(candidate)
			);
			if (decoded !== undefined) files.push(file_ref(decoded));
		}
		stagedPhotos = files;
	}

	function submitPhotos(jobId: Id<'job_assignments'>): void {
		const photos = stagedPhotos;
		if (photos.length === 0 || uploadCtx === null) return;
		photoUploadAct.run(
			uploadCtx.create.photo_evidence(
				photos.map((photo) => ({
					job_assignment_id: jobId,
					photo
				}))
			),
			{
				saved:
					photos.length === 1
						? t('component.photos_uploaded_one')
						: t('component.photos_uploaded_many', { count: photos.length }),
				then: () => {
					stagedPhotos = [];
					uploadingPhotos = false;
				}
			}
		);
	}
	const recordActions = $derived<readonly RecordAction[]>(
		uploadCtx !== null
			? [
					{
						key: 'upload-photo-evidence',
						icon: 'lucide:camera',
						label: t('component.upload_photo_evidence'),
						run: () => {
							uploadingPhotos = true;
						}
					}
				]
			: []
	);
</script>

{#snippet conversation()}
	{#if id && talkCtx !== null}<Conversation ctx={talkCtx} job={id} on_open={show} />{/if}
{/snippet}

{#snippet evidence()}
	{#if id && controllerCtx !== null}
		<Scroll name={t('component.suspicion_logs')} size="fill" inset>
			<SuspicionPanel ctx={controllerCtx} job={id} on_open={show} />
		</Scroll>
	{/if}
{/snippet}

{#snippet assigneeEditor({ id: controlId, value, disabled, error, form }: FieldEditor)}
	{@const contactValue = textOf(form.get('assignee_contact'))}
	<Stack gap="xs">
		<SegmentedControl
			label={t('component.assign_mode_label')}
			value={assignMode}
			{disabled}
			options={[
				{ value: 'member', label: t('component.assign_mode_member'), icon: 'lucide:user' },
				{ value: 'contact', label: t('component.assign_mode_contact'), icon: 'lucide:at-sign' }
			]}
			on_change={(next) => (assignModeOverride = next)}
		/>
		{#if assignMode === 'member'}
			<Picker
				{ctx}
				of="sys_user"
				id={controlId}
				value={idTextOf(value)}
				{disabled}
				invalid={error !== undefined}
				on_change={(next) => {
					form.set('assignee_user_id', next);
					form.set('assignee_contact', null);
				}}
			/>
		{:else}
			<Input
				id={controlId}
				type="text"
				inputmode="text"
				autocapitalize="none"
				autocorrect="off"
				enterkeyhint="done"
				value={contactValue}
				{disabled}
				aria-invalid={error !== undefined || undefined}
				placeholder={t('component.contractor_contact_placeholder')}
				oninput={(e) => {
					const next = e.currentTarget.value.trim();
					form.set('assignee_contact', next === '' ? null : next);
					form.set('assignee_user_id', null);
				}}
			/>
		{/if}
		{#if assignMode === 'contact' && record != null && record.assignee_user_id == null && contactValue !== ''}
			<p class="text-meta text-warning">{t('component.contractor_contact_unmatched_hint')}</p>
		{/if}
	</Stack>
{/snippet}

{#snippet assigneeView({ id: controlId, value }: FieldView)}
	{@const linkedId = idTextOf(value)}
	{#if linkedId !== null}
		<Picker {ctx} of="sys_user" id={controlId} value={linkedId} on_change={() => {}} readonly />
	{:else if controllerRecord != null && (controllerRecord.assignee_contact?.trim() ?? '') !== ''}
		<Cluster gap="xs" align="center">
			<span id={controlId} class="text-sm">{controllerRecord.assignee_contact}</span>
			<Badge variant="warning">{t('component.no_contractor')}</Badge>
		</Cluster>
	{:else}
		<span id={controlId} class="text-sm text-muted-foreground">{t('component.no_contractor')}</span>
	{/if}
{/snippet}

{#if record == null}
	<RecordShell
		{ctx}
		of="job_assignments"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
	>
		<Form
			{ctx}
			of="job_assignments"
			mode="create"
			values={view.mode === 'create' ? view.values : {}}
			submit={t('component.create_assignment')}
			on_reset={() => (assignModeOverride = null)}
		>
			{#snippet children(form)}
				{#snippet newSiteAction()}
					{#if controllerCtx !== null && (view.mode !== 'create' || view.values.site_id == null)}
						<Button variant="outline" onclick={() => (addingSiteFor = form)}>
							<Icon name="lucide:map-pin-plus" class="size-4" />{t('component.new_site_by_address')}
						</Button>
					{/if}
				{/snippet}
				<Section
					icon="lucide:briefcase"
					first
					name="job"
					title={t('section.job')}
					actions={newSiteAction}
				>
					<Grid minimum="compact">
						{#if view.mode !== 'create' || view.values.site_id == null}
							<Field {ctx} name="site_id" label={t('component.site')} />
						{/if}
						<Field {ctx} name="title" label={t('component.job_title')} />
						<Field {ctx} name="nature" label={t('component.job_nature')} />
						<Field {ctx} name="scheduled_for" label={t('component.scheduled_date')} />
						<Field
							{ctx}
							name="assignee_user_id"
							label={t('component.contractor')}
							editor={assigneeEditor}
						/>
						<Column span="all">
							<Field {ctx} name="description" label={t('component.job_description_scope')} />
						</Column>
					</Grid>
				</Section>
			{/snippet}
		</Form>
	</RecordShell>

	<Sheet
		open={addingSiteFor !== null}
		on_open_change={(open) => {
			if (!open) addingSiteFor = null;
		}}
		title={t('component.new_site_by_address')}
	>
		{#if addingSiteFor !== null && controllerCtx !== null}
			{@const targetForm = addingSiteFor}
			<Form
				ctx={controllerCtx}
				of="sites"
				mode="create"
				submit={t('component.add_site')}
				on_outcome={(o) => {
					if (o.kind !== 'committed') return;
					const created = o.records.find((row) => row.model === 'sites');
					if (created !== undefined) targetForm.set('site_id', created.id);
					addingSiteFor = null;
				}}
			>
				{#snippet children()}
					<Grid minimum="compact">
						<Field ctx={controllerCtx} name="location" address="address" />
						<Field ctx={controllerCtx} name="unit_number" />
					</Grid>
				{/snippet}
			</Form>
		{/if}
	</Sheet>
{:else}
	<RecordShell
		{ctx}
		of="job_assignments"
		id={record.id}
		subtitle={['status', 'dispatched_at']}
		record_actions={recordActions}
		{...finding
			? { icon: 'lucide:shield-alert', badge: t('component.suspicion_open'), hint: finding.reason }
			: {}}
		tabs={[
			...(talkCtx !== null
				? [{ name: 'conversation', title: t('component.conversation'), body: conversation }]
				: []),
			...(controllerCtx !== null
				? [{ name: 'suspicions', title: t('component.suspicion_logs'), body: evidence }]
				: [])
		]}
	>
		<Form
			{ctx}
			of="job_assignments"
			mode="update"
			id={record.id}
			{record}
			on_reset={() => (assignModeOverride = null)}
		>
			{#snippet children()}
				{#if controllerCtx === null}
					{#if uploadCtx !== null}
						<Surface tone="subtle" padding="sm" radius="control">
							<Cluster justify="between" align="center" gap="sm">
								<Stack gap="xs" class="min-w-0">
									<p class="truncate text-sm font-medium">{record.nature ?? record.title}</p>
									<p class="truncate text-meta">
										{record.scheduled_for ? String(record.scheduled_for) : record.title}
									</p>
								</Stack>
								<Button variant="brand" onclick={() => (uploadingPhotos = true)}>
									<Icon name="lucide:camera" class="size-4" />
									{t('component.upload_photo_evidence')}
								</Button>
							</Cluster>
						</Surface>
					{/if}
					<Section icon="lucide:trending-up" first name="progress" title={t('section.progress')}>
						<Grid minimum="compact">
							<Field {ctx} name="status" />
							<Field {ctx} name="dispatched_at" label={t('component.dispatched_at')} readonly />
							<Field {ctx} name="completed_at" label={t('component.completed_at')} readonly />
						</Grid>
					</Section>
					<Section icon="lucide:circle-check" name="completion" title={t('section.completion')}>
						<Grid minimum="compact">
							<Field {ctx} name="amount_charged" label={t('component.value_charged')} />
							<Column span="all">
								<Field {ctx} name="summary" label={t('component.completion_summary')} />
							</Column>
						</Grid>
					</Section>
					<Section
						icon="lucide:briefcase"
						name="job"
						title={t('component.job_scope')}
						default_open={false}
						summary={record.nature ?? record.title}
					>
						<Grid minimum="compact">
							<Field {ctx} name="site_id" label={t('component.site')} />
							<Field {ctx} name="title" label={t('component.job_title')} />
							<Field {ctx} name="nature" label={t('component.job_nature')} />
							<Field {ctx} name="scheduled_for" label={t('component.scheduled_date')} />
							<Field
								{ctx}
								name="assignee_user_id"
								label={t('component.contractor')}
								editor={assigneeEditor}
								view={assigneeView}
							/>
							<Column span="all">
								<Field {ctx} name="description" label={t('component.job_description_scope')} />
							</Column>
						</Grid>
					</Section>
				{:else}
					<Section icon="lucide:briefcase" first name="job" title={t('component.job_scope')}>
						<Grid minimum="compact">
							<Field {ctx} name="site_id" label={t('component.site')} />
							<Field {ctx} name="title" label={t('component.job_title')} />
							<Field {ctx} name="nature" label={t('component.job_nature')} />
							<Field {ctx} name="scheduled_for" label={t('component.scheduled_date')} />
							<Field
								{ctx}
								name="assignee_user_id"
								label={t('component.contractor')}
								editor={assigneeEditor}
								view={assigneeView}
							/>
							<Column span="all">
								<Field {ctx} name="description" label={t('component.job_description_scope')} />
							</Column>
						</Grid>
					</Section>
					<Section icon="lucide:trending-up" name="progress" title={t('section.progress')}>
						<Grid minimum="compact">
							<Field {ctx} name="status" />
							<Field {ctx} name="dispatched_at" label={t('component.dispatched_at')} readonly />
							<Field {ctx} name="completed_at" label={t('component.completed_at')} readonly />
						</Grid>
					</Section>
					<Section icon="lucide:circle-check" name="completion" title={t('section.completion')}>
						<Grid minimum="compact">
							<Field {ctx} name="amount_charged" label={t('component.value_charged')} />
							<Column span="all">
								<Field {ctx} name="summary" label={t('component.completion_summary')} />
							</Column>
						</Grid>
					</Section>
				{/if}
				<Section
					icon="lucide:map-pin"
					name="reported_location"
					title={t('component.reported_location')}
					default_open={false}
					summary={record.location_address || t('component.not_recorded')}
				>
					<Field {ctx} name="location" address="location_address" label="" />
				</Section>
			{/snippet}
		</Form>
	</RecordShell>

	{#snippet uploadPhotoFooter()}
		{#if id != null && uploadCtx !== null}
			{@const busy = bytesUploading || photoUploadAct.pending}
			<Cluster gap="xs" justify="end" class="w-full">
				<Button
					variant="ghost"
					disabled={photoUploadAct.pending}
					onclick={() => {
						stagedPhotos = [];
						uploadingPhotos = false;
					}}
				>
					{t('component.cancel')}
				</Button>
				<Button disabled={stagedPhotos.length === 0 || busy} onclick={() => submitPhotos(id)}>
					{#if busy}
						<Spinner class="size-4 shrink-0" />
					{:else}
						<Icon name="lucide:upload" class="size-4 shrink-0" />
					{/if}
					<SteadyLabel
						text={busy ? t('component.uploading_photos') : uploadReadyLabel}
						other={busy ? uploadReadyLabel : t('component.uploading_photos')}
					/>
				</Button>
			</Cluster>
		{/if}
	{/snippet}

	<Sheet
		open={uploadingPhotos}
		on_open_change={(open) => {
			if (!open && photoUploadAct.pending) return;
			uploadingPhotos = open;
			if (!open) stagedPhotos = [];
		}}
		title={t('component.upload_photo_evidence')}
		footer={uploadingPhotos && id != null && uploadCtx !== null ? uploadPhotoFooter : undefined}
	>
		{#if uploadingPhotos && id != null && uploadCtx !== null}
			<Bound inset>
				<Stack gap="md">
					<p class="text-sm text-muted-foreground">
						{t('component.upload_photo_evidence_description')}
					</p>
					<FileInput
						ctx={uploadCtx}
						name="photo_evidence.photo"
						kind={PHOTO_UPLOAD_KIND}
						capture="environment"
						value={stagedPhotos}
						on_change={handleStagedPhotos}
						on_pending_change={(pending) => (bytesUploading = pending)}
						disabled={photoUploadAct.pending}
					/>
				</Stack>
			</Bound>
		{/if}
	</Sheet>
{/if}

{#if opened !== null}
	{#await import('../../../../lib/photo-dialog.svelte') then { default: PhotoDialog }}
		<PhotoDialog {ctx} bind:photo={opened} />
	{/await}
{/if}
