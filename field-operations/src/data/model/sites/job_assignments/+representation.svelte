<script lang="ts">
	/**
	 * A job: its scope and progress (assigned to a workspace member or matched via contractor email/phone), its
	 * conversation and in-app photo evidence uploads, and for a controller its review evidence and findings.
	 */
	import { file_ref, type PageContext } from '@norbital-ai/fuselage/page';
	import type { FileRef, Id } from '@norbital-ai/fuselage';
	import {
		type FieldEditor,
		type FieldView,
		type FormState,
		type RecordView,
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
		Sheet,
		Spinner,
		use_act
	} from '@norbital-ai/ui';
	import { Cluster, Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import { Array as Arr, Option, Schema } from 'effect';
	import Conversation from '../../../../lib/conversation.svelte';
	import SuspicionPanel from '../../../../lib/suspicion-panel.svelte';
	import PhotoDialog from '../../../../lib/photo-dialog.svelte';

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
		max: '20MiB',
		many: true
	} as const;

	const textOf = (value: Value): string => (typeof value === 'string' ? value : '');
	const idTextOf = (value: Value): string | null =>
		typeof value === 'string' && value !== '' ? value : null;

	let {
		ctx,
		view
	}: {
		ctx: PageContext;
		view: RecordView<'job_assignments'>;
	} = $props();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const id = $derived(record?.id);
	/** The evidence tab and the finding banner are the controller's; the conversation is theirs and the contractor's. */
	const reviewer = ctx.policies.includes('field_ops_controller');
	const talker = reviewer || ctx.policies.includes('field_ops_contractor');
	const canUploadPhoto = $derived.by(() => {
		const exposure = ctx.catalog?.['photo_evidence'];
		const grant = exposure?.grants?.create;
		return grant !== undefined
			? grant === 'allow' || grant === 'conditional'
			: exposure?.create !== undefined;
	});
	const defaultAssignMode = $derived<AssignMode>(
		record != null &&
			reviewer &&
			record.assignee_user_id == null &&
			(record.assignee_contact?.trim() ?? '') !== ''
			? 'contact'
			: 'member'
	);
	let assignModeOverride = $state<AssignMode | null>(null);
	const assignMode = $derived<AssignMode>(assignModeOverride ?? defaultAssignMode);

	const open = $derived(
		id == null || !reviewer
			? null
			: ctx.query({
					suspicious_activity_logs: {
						where: { job_assignment_id: { eq: id }, resolved_at: { is_null: true } },
						fields: ['reason'],
						limit: 1
					}
				})
	);
	const finding = $derived(open?.current?.suspicious_activity_logs.rows[0]);
	let addingSiteFor = $state<FormState | null>(null);
	let uploadingPhotos = $state(false);
	let stagedPhotos = $state<FileRef[]>([]);
	let bytesUploading = $state(false);
	const photoUploadAct = use_act(ctx);
	let opened = $state<{
		name: string;
		url: string;
	} | null>(null);
	const show = (photo: { name: string; url: string }) => (opened = photo);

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
		if (photos.length === 0) return;
		photoUploadAct.run(
			ctx.act({
				'photo_evidence.create': photos.map((photo) => ({
					job_assignment_id: jobId,
					photo
				}))
			}),
			{
				saved: t('component.photos_uploaded', { count: photos.length }),
				then: () => {
					stagedPhotos = [];
					uploadingPhotos = false;
				}
			}
		);
	}
</script>

{#snippet conversation()}{#if id}<Conversation {ctx} job={id} on_open={show} />{/if}{/snippet}
{#snippet evidence()}{#if id}<SuspicionPanel {ctx} job={id} on_open={show} />{/if}{/snippet}

{#snippet uploadAction()}
	{#if canUploadPhoto}
		<Button variant="outline" onclick={() => (uploadingPhotos = true)}>
			<Icon name="lucide:camera" class="size-4" />{t('component.upload_photo_evidence')}
		</Button>
	{/if}
{/snippet}

{#snippet assigneeEditor({ id: controlId, value, disabled, error, form }: FieldEditor)}
	{@const contactValue = textOf(form.get('assignee_contact'))}
	<Stack gap="xs">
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
		<Button
			variant="ghost"
			{disabled}
			onclick={() => (assignModeOverride = assignMode === 'member' ? 'contact' : 'member')}
		>
			{assignMode === 'member'
				? t('component.assign_mode_contact')
				: t('component.assign_mode_member')}
		</Button>
		{#if assignMode === 'contact' && record != null && record.assignee_user_id == null && contactValue !== ''}
			<p class="text-micro text-warning">{t('component.contractor_contact_unmatched_hint')}</p>
		{/if}
	</Stack>
{/snippet}

{#snippet assigneeView({ id: controlId, value }: FieldView)}
	{@const linkedId = idTextOf(value)}
	{#if linkedId !== null}
		<Picker {ctx} of="sys_user" id={controlId} value={linkedId} on_change={() => {}} readonly />
	{:else if reviewer && (record?.assignee_contact?.trim() ?? '') !== ''}
		<Cluster gap="xs" align="center">
			<span id={controlId} class="text-sm">{record?.assignee_contact}</span>
			<Badge variant="warning">{t('component.no_contractor')}</Badge>
		</Cluster>
	{:else}
		<span id={controlId} class="text-sm text-muted-foreground">{t('component.no_contractor')}</span>
	{/if}
{/snippet}

{#if record == null}
	<Stack gap="md">
		<Sheet
			open={addingSiteFor !== null}
			on_open_change={(open) => {
				if (!open) addingSiteFor = null;
			}}
			title={t('component.new_site_by_address')}
		>
			{#if addingSiteFor !== null}
				{@const targetForm = addingSiteFor}
				<Form
					{ctx}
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
							<Field {ctx} name="location" address="address" />
							<Field {ctx} name="unit_number" />
						</Grid>
					{/snippet}
				</Form>
			{/if}
		</Sheet>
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
						{#if view.mode !== 'create' || view.values.site_id == null}
							<Button variant="outline" onclick={() => (addingSiteFor = form)}>
								<Icon name="lucide:map-pin-plus" class="size-4" />{t(
									'component.new_site_by_address'
								)}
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
	</Stack>
{:else}
	<RecordShell
		{ctx}
		of="job_assignments"
		id={record.id}
		subtitle={['status', 'dispatched_at']}
		footer_actions={uploadAction}
		{...finding
			? { icon: 'lucide:shield-alert', badge: t('component.suspicion_open'), hint: finding.reason }
			: {}}
		tabs={[
			...(talker
				? [{ name: 'conversation', title: t('component.conversation'), body: conversation }]
				: []),
			...(reviewer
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
				<Section icon="lucide:briefcase" first name="job" title={t('component.job_scope')}>
					<Grid minimum="compact">
						<Field {ctx} name="site_id" label={t('component.site')} />
						<Field {ctx} name="title" label={t('component.job_title')} />
						<Field {ctx} name="nature" label={t('component.job_nature')} />
						<Field {ctx} name="scheduled_for" label={t('component.scheduled_date')} />
						<Column span="all">
							<Field {ctx} name="description" label={t('component.job_description_scope')} />
						</Column>
					</Grid>
				</Section>
				<Section icon="lucide:trending-up" name="progress" title={t('section.progress')}>
					<Grid minimum="compact">
						<Field {ctx} name="status" />
						<Field
							{ctx}
							name="assignee_user_id"
							label={t('component.contractor')}
							editor={assigneeEditor}
							view={assigneeView}
						/>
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

	<Sheet
		open={uploadingPhotos}
		on_open_change={(open) => {
			if (!open && photoUploadAct.pending) return;
			uploadingPhotos = open;
			if (!open) stagedPhotos = [];
		}}
		title={t('component.upload_photo_evidence')}
	>
		{#if uploadingPhotos && id != null}
			<Stack gap="md">
				<p class="text-sm text-muted-foreground">
					{t('component.upload_photo_evidence_description')}
				</p>
				<FileInput
					{ctx}
					name="photo_evidence.photo"
					kind={PHOTO_UPLOAD_KIND}
					value={stagedPhotos}
					on_change={handleStagedPhotos}
					on_pending_change={(busy) => (bytesUploading = busy)}
					disabled={photoUploadAct.pending}
				/>
				<Cluster gap="xs" justify="end">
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
					<Button
						disabled={stagedPhotos.length === 0 || bytesUploading || photoUploadAct.pending}
						onclick={() => submitPhotos(id)}
					>
						{#if bytesUploading || photoUploadAct.pending}
							<Spinner class="size-4" />
							{t('component.uploading_photos')}
						{:else}
							<Icon name="lucide:upload" class="size-4" />
							{stagedPhotos.length > 0
								? t('component.upload_photos_count', { count: stagedPhotos.length })
								: t('component.upload_photo_evidence')}
						{/if}
					</Button>
				</Cluster>
			</Stack>
		{/if}
	</Sheet>
{/if}

<PhotoDialog bind:photo={opened} />
