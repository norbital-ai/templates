<script lang="ts">
	/**
	 * A job's review evidence for a controller: the integrity facts of its photos (including unreadable photos whose
	 * inspection failed), the photos from other assignments the review showed the model beside its own (from the
	 * reviews' stored bases), and its findings, each open one closed by writing what was concluded. Embedded in a
	 * review's own evidence, `findings` leaves the findings and manual review controls out.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { FileRef, Id } from '@norbital-ai/fuselage';
	import {
		Popover,
		Alert,
		Badge,
		Button,
		EmptyState,
		enum_text,
		Form,
		format,
		Icon,
		Image,
		RunStatus,
		Surface,
		use_act
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import { reviewCandidatesFrom } from './suspicion-evidence.js';
	import { isMessageKey } from './format.js';
	let {
		ctx,
		job,
		on_open,
		findings = true
	}: {
		ctx: PageContext;
		job: Id<'job_assignments'>;
		on_open: (photo: { name: string; url: string }) => void;
		findings?: boolean;
	} = $props();
	const t = ctx.t;
	const reviewAct = use_act(ctx);
	let reviewRun = $state<string | null>(null);
	function runReview(): void {
		const handle = ctx.run('review_job_assignment_suspicion', { assignment_id: job });
		reviewRun = handle.id;
		reviewAct.run(handle);
	}
	/** The job's flagged photos plus any unreadable photos whose inspection failed. */
	const photos = $derived(
		ctx.query({
			photo_evidence: {
				where: {
					job_assignment_id: { eq: job },
					or: [{ flags: { ne: [] } }, { inspection: { eq: 'failed' } }]
				},
				fields: ['photo', 'flags', 'inspection', 'inspection_failure_reason'],
				limit: 250
			}
		})
	);
	const reviews = $derived(
		ctx.query({
			suspicion_reviews: {
				where: { job_assignment_id: { eq: job } },
				order_by: { reviewed_at: 'desc' },
				fields: ['basis'],
				limit: 100
			}
		})
	);
	const candidates = $derived(
		reviewCandidatesFrom((reviews.current?.suspicion_reviews.rows ?? []).map((r) => r.basis))
	);
	/** Both sides of every pair the review showed the model: the other assignment's photo and this job's own. */
	const paired = $derived(
		candidates.length === 0
			? null
			: ctx.query({
					photo_evidence: {
						where: {
							id: { in: [...new Set(candidates.flatMap((c) => [c.id, ...c.matchedPhotoIds]))] }
						},
						fields: ['photo'],
						limit: 250,
						job_assignment_id: { fields: ['title'] }
					}
				})
	);
	const logs = $derived(
		!findings
			? null
			: ctx.query({
					suspicious_activity_logs: {
						where: { job_assignment_id: { eq: job } },
						order_by: 'created_at',
						fields: ['reason', 'resolution', 'resolved_at'],
						limit: 100
					}
				})
	);
	const view = (file: FileRef) => ({ name: file.name, url: ctx.file_url(file, { preview: 1024 }) });
	const flagged = $derived(photos.current?.photo_evidence.rows ?? []);
	const pairs = $derived(
		candidates.flatMap((candidate) => {
			const pairRows = paired?.current?.photo_evidence.rows ?? [];
			const other = pairRows.find((row) => row.id === candidate.id);
			return candidate.matchedPhotoIds.flatMap((own) => {
				const mine = pairRows.find((p) => p.id === own);
				return mine === undefined || other === undefined
					? []
					: [{ id: `${own}:${candidate.id}`, distance: candidate.distance, mine, other }];
			});
		})
	);
</script>

<Stack gap="md">
	{#if findings}
		<Inline justify="between" align="center" gap="sm">
			<p class="min-w-0 text-tiny text-muted-foreground">
				{t('component.suspicion_logs_description')}
			</p>
			<span class="inline-flex size-8 shrink-0 pointer-coarse:size-11" aria-live="polite">
				{#if reviewRun !== null}
					<Popover.Root>
						<Popover.Trigger
							class="inline-flex size-full items-center justify-center rounded-sm hover:bg-accent text-muted-foreground"
							aria-label={t('app.field_ops_controller.run_suspicion_review')}
							title={t('app.field_ops_controller.run_suspicion_review')}
						>
							<Icon name="lucide:activity" class="size-4" />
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
			</span>
			<Button variant="outline" class="shrink-0" disabled={reviewAct.pending} onclick={runReview}>
				<Icon name="lucide:shield-alert" class="size-3.5" />
				{t('app.field_ops_controller.run_suspicion_review')}
			</Button>
		</Inline>
	{/if}
	<Grid minimum="compact" gap="md">
		<Surface
			as="section"
			tone="card"
			padding="sm"
			radius="control"
			aria-label={t('component.evidence_facts')}
		>
			<h4 class="text-label">{t('component.evidence_facts')}</h4>
			<p class="text-tiny text-muted-foreground">{t('component.evidence_facts_description')}</p>
			{#if photos.error}<p class="pt-2 text-tiny text-destructive" role="alert">
					{t('component.evidence_load_failed')}
				</p>{:else if flagged.length === 0}<EmptyState
					variant="inset"
					title={t('component.evidence_facts_empty')}
				/>{:else}<Stack gap="sm" class="pt-2">
					{#each flagged as photo (photo.id)}
						<Inline
							as="button"
							type="button"
							class="w-full text-left"
							onclick={() => on_open(view(photo.photo))}
						>
							<Image
								src={ctx.file_url(photo.photo, { preview: 1024 })}
								alt={photo.photo.name}
								class="size-14 shrink-0 rounded-md"
								image_class="size-full object-cover"
								loading="lazy"
							/>
							<span class="min-w-0">
								<span class="block truncate text-tiny font-medium">{photo.photo.name}</span>
								<Cluster gap="xs">
									{#if photo.inspection === 'failed'}
										<Badge variant="destructive">
											{t('models.photo_evidence.fields.inspection.failed')}
										</Badge>
									{/if}
									{#each photo.flags as flag (flag)}
										<Badge variant="outline">
											{enum_text(flag, {
												t: (key) => (isMessageKey(key) ? ctx.t(key) : key),
												model: 'photo_evidence',
												field: 'flags'
											})}
										</Badge>
									{/each}
								</Cluster>
								{#if photo.inspection === 'failed' && photo.inspection_failure_reason}
									<span class="block pt-0.5 text-micro text-destructive break-words">
										{photo.inspection_failure_reason}
									</span>
								{/if}
							</span>
						</Inline>
					{/each}
				</Stack>{/if}
		</Surface>
		<Surface
			as="section"
			tone="card"
			padding="sm"
			radius="control"
			aria-label={t('component.similar_photos_other_assignments')}
		>
			<h4 class="text-label">{t('component.similar_photos_other_assignments')}</h4>
			<p class="text-tiny text-muted-foreground">
				{t('component.similar_photos_other_assignments_description')}
			</p>
			{#if reviews.error || paired?.error}<p class="pt-2 text-tiny text-destructive" role="alert">
					{t('component.similar_photos_load_failed')}
				</p>{:else if pairs.length === 0}<EmptyState
					variant="inset"
					title={t('component.similar_photos_other_assignments_empty')}
				/>{:else}<Stack gap="sm" class="pt-2">
					{#each pairs as pair (pair.id)}
						<Surface as="article" tone="subtle" padding="xs" radius="control">
							<p class="text-micro text-muted-foreground">
								{t('component.shown_to_review_agent')} · {t('component.similar_photo_distance', {
									distance: format({ kind: 'number' }, pair.distance, { locale: ctx.locale })
								})}
							</p>
							<Cluster gap="xs" align="center">
								<button type="button" onclick={() => on_open(view(pair.mine.photo))}>
									<Image
										src={ctx.file_url(pair.mine.photo, { preview: 1024 })}
										alt={pair.mine.photo.name}
										class="h-14 w-20 rounded"
										image_class="size-full object-cover"
									/>
								</button>
								<Icon name="lucide:arrow-left-right" class="size-3.5 text-muted-foreground" />
								<button type="button" onclick={() => on_open(view(pair.other.photo))}>
									<Image
										src={ctx.file_url(pair.other.photo, { preview: 1024 })}
										alt={pair.other.photo.name}
										class="h-14 w-20 rounded"
										image_class="size-full object-cover"
									/>
								</button>
								<span class="text-micro text-muted-foreground">
									{pair.other.job_assignment_id?.title ??
										t('component.similar_photo_assignment_unavailable')}
								</span>
							</Cluster>
						</Surface>
					{/each}
				</Stack>{/if}
		</Surface>
	</Grid>
	{#if findings}<section aria-label={t('component.suspicion_judgements')}>
			<h4 class="text-label">{t('component.suspicion_judgements')}</h4>
			{#if logs?.error}<p class="text-tiny text-destructive" role="alert">
					{t('component.suspicion_load_failed')}
				</p>{:else if logs?.current?.suspicious_activity_logs.rows.length === 0}<EmptyState
					variant="inset"
					title={t('component.suspicion_logs_empty')}
				/>{/if}
			<Stack gap="sm">
				{#each logs?.current?.suspicious_activity_logs.rows ?? [] as log (log.id)}
					{#if log.resolved_at == null}
						<Alert.Root variant="warning" size="sm">
							<Icon name="lucide:shield-alert" class="size-4" />
							<Alert.Title>{t('component.suspicion_open')}</Alert.Title>
							<Alert.Description>
								<Stack gap="xs">
									<p class="text-tiny break-words">{log.reason}</p>
									<Form
										{ctx}
										of={{ automation: 'suspicious_activity_logs_resolve' }}
										values={{ finding: [log.id] }}
										fields={['resolution']}
										submit={t('component.suspicion_resolve')}
									/>
								</Stack>
							</Alert.Description>
						</Alert.Root>
					{:else}
						<Surface tone="card" padding="sm" radius="control">
							<Stack gap="xs">
								<p class="text-tiny font-medium">
									<Icon name="lucide:shield-check" class="inline size-4" />
									{t('component.suspicion_resolved')}
								</p>
								<p class="text-tiny break-words">{log.reason}</p>
								<p class="text-tiny text-muted-foreground">
									{log.resolution ?? t('component.suspicion_resolution_missing')}
								</p>
							</Stack>
						</Surface>
					{/if}
				{/each}
			</Stack>
		</section>{/if}
</Stack>
