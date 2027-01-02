<script lang="ts">
	import { file_ref, type PageContext } from '@norbital-ai/fuselage/page';
	import type { FileRef, Id } from '@norbital-ai/fuselage';
	import {
		Alert,
		Badge,
		Button,
		EmptyState,
		enum_text,
		Form,
		format,
		Icon,
		Image,
		Popover,
		RunStatus,
		Section,
		Sheet,
		Surface,
		use_act
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import { isMessageKey } from './format.js';
	import { reviewPairsFrom } from '../service/suspicion_evidence/+service.js';

	let {
		ctx,
		job,
		on_open,
		findings = true
	}: {
		ctx: PageContext<'field_ops_controller' | '$approval'>;
		job: Id<'job_assignments'>;
		on_open: (photo: { name: string; url: string; original_url?: string }) => void;
		findings?: boolean;
	} = $props();

	const t = ctx.t;
	const tk = (key: string) => (isMessageKey(key) ? ctx.t(key) : key);
	const controllerCtx = $derived(ctx.for('field_ops_controller'));
	const reviewAct = use_act(ctx);
	let reviewRun = $state<string | null>(null);
	let raisingFinding = $state(false);
	let resolvingId = $state<Id<'suspicious_activity_logs'> | null>(null);

	function runReview(): void {
		if (controllerCtx === null) return;
		const handle = controllerCtx.run('review_job_assignment_suspicion', { assignment_id: job });
		reviewRun = handle.id;
		reviewAct.run(handle);
	}

	const photos = $derived(
		ctx.query.photo_evidence({
			name: 'evidence',
			where: {
				job_assignment_id: { eq: job },
				or: [{ flags: { ne: [] } }, { inspection: { eq: 'failed' } }]
			},
			limit: 200
		})
	);
	const reviews = $derived(
		ctx.query.suspicion_reviews({
			name: 'row',
			where: { job_assignment_id: { eq: job } },
			order_by: { reviewed_at: 'desc' },
			omit: ['basis_hash', 'source_key', 'reason'],
			limit: 50
		})
	);
	const logs = $derived(
		findings
			? ctx.query.suspicious_activity_logs({
					name: 'default',
					where: { job_assignment_id: { eq: job } },
					order_by: 'created_at',
					omit: ['job_assignment_id', 'evidence_id', 'review_id'],
					limit: 100
				})
			: null
	);
	const view = (file: FileRef) => ({
		name: file.name,
		url: ctx.file_url(file, { preview: 1024 }),
		original_url: ctx.file_url(file)
	});
	const snapshotUrl = (fileId: string, fileName: string) =>
		ctx.file_url(file_ref({ id: fileId, name: fileName, mime: 'image/jpeg' }), { preview: 1024 });
	const snapshotOriginalUrl = (fileId: string, fileName: string) =>
		ctx.file_url(file_ref({ id: fileId, name: fileName, mime: 'image/jpeg' }));

	const flagged = $derived(photos.current?.rows ?? []);
	const reviewRows = $derived(reviews.current?.rows ?? []);
	const pairs = $derived(reviewPairsFrom(reviewRows.map((r) => r.basis)));
	const logRows = $derived(logs?.current?.rows ?? []);
</script>

<Stack gap="md">
	{#if findings}
		<Cluster justify="between" align="center" gap="sm">
			<p class="min-w-0 text-meta">
				{t('component.suspicion_logs_description')}
			</p>
			<Cluster gap="xs" align="center">
				{#if reviewRun !== null}
					<Popover.Root>
						<Popover.Trigger>
							{#snippet child({ props })}
								<Button
									{...props}
									variant="ghost"
									size="icon"
									aria-label={t('app.field_ops_controller.run_suspicion_review')}
								>
									<Icon name="lucide:activity" class="size-4 text-muted-foreground" />
								</Button>
							{/snippet}
						</Popover.Trigger>
						<Popover.Content align="end" max_width={384} class="wrap-anywhere text-sm">
							<RunStatus
								{ctx}
								automation="review_job_assignment_suspicion"
								run={reviewRun}
								title={t('app.field_ops_controller.run_suspicion_review')}
							/>
						</Popover.Content>
					</Popover.Root>
				{/if}
				{#if controllerCtx !== null}
					<Button variant="outline" onclick={() => (raisingFinding = true)}>
						<Icon name="lucide:flag" class="size-3.5" />
						{t('component.raise_finding')}
					</Button>
					<Button variant="outline" disabled={reviewAct.pending} onclick={runReview}>
						<Icon name="lucide:shield-alert" class="size-3.5" />
						{t('app.field_ops_controller.run_suspicion_review')}
					</Button>
				{/if}
			</Cluster>
		</Cluster>
	{/if}

	<Grid minimum="compact" gap="md">
		<Surface
			as="section"
			tone="card"
			padding="sm"
			radius="control"
			aria-label={t('component.evidence_facts')}
		>
			<Stack gap="sm">
				<Stack gap="xs">
					<p class="text-label">{t('component.evidence_facts')}</p>
					<p class="text-meta">{t('component.evidence_facts_description')}</p>
				</Stack>
				{#if photos.error}
					<p class="text-sm text-destructive" role="alert">
						{t('component.evidence_load_failed')}
					</p>
				{:else if flagged.length === 0}
					<EmptyState variant="inset" title={t('component.evidence_facts_empty')} />
				{:else}
					<Stack gap="sm">
						{#each flagged as photo (photo.id)}
							<Inline
								as="button"
								type="button"
								gap="sm"
								align="start"
								class="-m-1 w-full rounded-control p-1 text-left transition-colors hover:bg-surface-hover active:bg-accent"
								aria-label={t('component.open_photo', { name: photo.photo.name })}
								onclick={() => on_open(view(photo.photo))}
							>
								<Image
									src={ctx.file_url(photo.photo, { preview: 1024 })}
									alt={photo.photo.name}
									class="size-14 shrink-0 rounded-md"
									image_class="size-full object-cover"
									loading="lazy"
								/>
								<Stack gap="xs" class="min-w-0">
									<span class="block truncate text-sm font-medium">{photo.photo.name}</span>
									<Cluster gap="xs">
										{#if photo.inspection === 'failed'}
											<Badge variant="destructive">
												{t('models.photo_evidence.fields.inspection.failed')}
											</Badge>
										{/if}
										{#each photo.flags as flag (flag)}
											<Badge variant="outline">
												{enum_text(flag, {
													t: tk,
													model: 'photo_evidence',
													field: 'flags'
												})}
											</Badge>
										{/each}
									</Cluster>
									{#if photo.inspection === 'failed' && photo.inspection_failure_reason}
										<span class="block text-meta text-destructive break-words">
											{photo.inspection_failure_reason}
										</span>
									{/if}
								</Stack>
							</Inline>
						{/each}
					</Stack>
				{/if}
			</Stack>
		</Surface>

		<Surface
			as="section"
			tone="card"
			padding="sm"
			radius="control"
			aria-label={t('component.similar_photos_other_assignments')}
		>
			<Stack gap="sm">
				<Stack gap="xs">
					<p class="text-label">{t('component.similar_photos_other_assignments')}</p>
					<p class="text-meta">{t('component.similar_photos_other_assignments_description')}</p>
				</Stack>
				{#if reviews.error}
					<p class="text-sm text-destructive" role="alert">
						{t('component.similar_photos_load_failed')}
					</p>
				{:else if pairs.length === 0}
					<EmptyState
						variant="inset"
						title={t('component.similar_photos_other_assignments_empty')}
					/>
				{:else}
					<Stack gap="sm">
						{#each pairs as pair (pair.id)}
							{@const ownUrl = snapshotUrl(pair.own.fileId, pair.own.fileName)}
							{@const ownOriginalUrl = snapshotOriginalUrl(pair.own.fileId, pair.own.fileName)}
							{@const candidateUrl = snapshotUrl(pair.candidate.fileId, pair.candidate.fileName)}
							{@const candidateOriginalUrl = snapshotOriginalUrl(
								pair.candidate.fileId,
								pair.candidate.fileName
							)}
							<Surface as="article" tone="subtle" padding="xs" radius="control">
								<Stack gap="xs">
									<p class="text-meta tabular-nums">
										{t('component.shown_to_review_agent')} · {t(
											'component.similar_photo_distance',
											{
												distance: format({ kind: 'number' }, pair.distance, { locale: ctx.locale })
											}
										)}
									</p>
									<Inline gap="xs" align="center">
										<button
											type="button"
											class="shrink-0 rounded transition-transform active:scale-[0.98]"
											aria-label={t('component.open_photo', { name: pair.own.fileName })}
											onclick={() =>
												on_open({
													name: pair.own.fileName,
													url: ownUrl,
													original_url: ownOriginalUrl
												})}
										>
											<Image
												src={ownUrl}
												alt={pair.own.fileName}
												class="h-14 w-20 rounded"
												image_class="size-full object-cover"
											/>
										</button>
										<Icon
											name="lucide:arrow-left-right"
											class="size-3.5 shrink-0 text-muted-foreground"
										/>
										<button
											type="button"
											class="shrink-0 rounded transition-transform active:scale-[0.98]"
											aria-label={t('component.open_photo', { name: pair.candidate.fileName })}
											onclick={() =>
												on_open({
													name: pair.candidate.fileName,
													url: candidateUrl,
													original_url: candidateOriginalUrl
												})}
										>
											<Image
												src={candidateUrl}
												alt={pair.candidate.fileName}
												class="h-14 w-20 rounded"
												image_class="size-full object-cover"
											/>
										</button>
									</Inline>
									<p class="truncate text-meta">
										{pair.candidate.assignmentTitle ??
											t('component.similar_photo_assignment_unavailable')}
									</p>
								</Stack>
							</Surface>
						{/each}
					</Stack>
				{/if}
			</Stack>
		</Surface>
	</Grid>

	{#if findings}
		<Section
			icon="lucide:gavel"
			name="judgements"
			title={t('component.suspicion_judgements')}
			default_open={true}
			summary={t('component.recorded_count', { count: logRows.length })}
		>
			{#if logs?.error}
				<p class="text-sm text-destructive" role="alert">
					{t('component.suspicion_load_failed')}
				</p>
			{:else if logRows.length === 0}
				<EmptyState variant="inset" title={t('component.suspicion_logs_empty')} />
			{:else}
				<Stack gap="sm">
					{#each logRows as log (log.id)}
						{#if log.status === 'open'}
							<Alert.Root variant="warning" size="sm">
								<Icon name="lucide:shield-alert" class="size-4" />
								<Alert.Title>{t('component.suspicion_open')}</Alert.Title>
								<Alert.Description>
									<Stack gap="sm">
										<p class="text-sm break-words">{log.reason}</p>
										{#if controllerCtx !== null}
											<Cluster gap="xs">
												<Button variant="outline" onclick={() => (resolvingId = log.id)}>
													{t('component.suspicion_resolve')}
												</Button>
											</Cluster>
										{/if}
									</Stack>
								</Alert.Description>
							</Alert.Root>
						{:else}
							<Surface tone="card" padding="sm" radius="control">
								<Stack gap="xs">
									<Inline gap="xs" align="center">
										<Icon name="lucide:shield-check" class="size-4 shrink-0 text-success" />
										<p class="text-label">{t('component.suspicion_resolved')}</p>
									</Inline>
									<p class="text-sm break-words">{log.reason}</p>
									<p class="text-sm text-muted-foreground break-words">
										{log.resolution ?? t('component.suspicion_resolution_missing')}
									</p>
									<p class="text-meta">
										{#if log.resolved_by?.name}
											{t('component.suspicion_resolved_by', { name: log.resolved_by.name })} ·
										{/if}
										{t('component.suspicion_resolved_at', {
											instant:
												format({ kind: 'instant' }, log.resolved_at ?? null, {
													locale: ctx.locale,
													zone: ctx.tz
												}) || '—'
										})}
									</p>
								</Stack>
							</Surface>
						{/if}
					{/each}
				</Stack>
			{/if}
		</Section>
	{/if}
</Stack>

<Sheet
	open={raisingFinding}
	on_open_change={(open) => (raisingFinding = open)}
	title={t('component.raise_finding')}
>
	{#if raisingFinding && controllerCtx !== null}
		<Form
			ctx={controllerCtx}
			of="suspicious_activity_logs"
			mode="create"
			values={{ job_assignment_id: job }}
			fields={['reason', 'evidence_id']}
			submit={t('component.raise_finding')}
			on_outcome={(outcome) => {
				if (outcome.kind === 'committed') raisingFinding = false;
			}}
		/>
	{/if}
</Sheet>

<Sheet
	open={resolvingId !== null}
	on_open_change={(open) => {
		if (!open) resolvingId = null;
	}}
	title={t('component.suspicion_resolution')}
>
	{#if resolvingId !== null && controllerCtx !== null}
		<Form
			ctx={controllerCtx}
			of={{ automation: 'suspicious_activity_logs_resolve' }}
			values={{ finding: [resolvingId] }}
			fields={['resolution']}
			submit={t('component.suspicion_resolve')}
			on_outcome={(outcome) => {
				if (outcome.kind === 'committed') resolvingId = null;
			}}
		/>
	{/if}
</Sheet>
