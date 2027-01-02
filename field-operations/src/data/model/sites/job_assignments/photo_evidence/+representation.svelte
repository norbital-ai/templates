<script lang="ts">
	import type { Id } from '@norbital-ai/fuselage';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Badge,
		Button,
		enum_text,
		Field,
		Form,
		format,
		Icon,
		Image,
		Popover,
		RecordShell,
		Section,
		Spinner,
		Surface,
		type BadgeVariant
	} from '@norbital-ai/ui';
	import { Cluster, Frame, Grid, Inline, Scroll, Split, Stack } from '@norbital-ai/ui/layout';
	import { isMessageKey } from '../../../../../lib/format.js';

	let {
		ctx,
		view
	}: { ctx: ModelPageContext<'photo_evidence'>; view: ModelRecordView<'photo_evidence'> } =
		$props();
	const t = ctx.t;
	const tk = (key: string) => (isMessageKey(key) ? ctx.t(key) : key);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const values = $derived(view.mode === 'create' ? view.values : {});
	const controllerCtx = $derived(ctx.for('field_ops_controller'));
	const controllerView = $derived(controllerCtx !== null ? view.for(controllerCtx) : null);
	const controllerRecord = $derived(
		controllerView !== null && controllerView.mode !== 'create' ? controllerView.record : null
	);

	let opened = $state<{ name: string; url: string; original_url?: string } | null>(null);

	const matchedIds = $derived<readonly Id<'photo_evidence'>[]>(
		controllerRecord === null ? [] : (controllerRecord.matched_evidence_ids ?? [])
	);
	const matchedQuery = $derived(
		controllerCtx === null || matchedIds.length === 0
			? null
			: controllerCtx.query.photo_evidence({
					name: 'matched',
					where: { id: { in: matchedIds } },
					limit: 25
				})
	);
	const matchedRows = $derived(matchedQuery?.current?.rows ?? []);

	const inspectionVariant = (state: 'pending' | 'inspected' | 'failed'): BadgeVariant => {
		if (state === 'inspected') return 'success';
		if (state === 'failed') return 'destructive';
		return 'info';
	};

	const flagVariant = (flag: string): BadgeVariant => {
		if (flag === 'exact_duplicate' || flag === 'visual_duplicate' || flag === 'location_mismatch')
			return 'destructive';
		return 'warning';
	};

	const formatInstant = (value: string | null | undefined) =>
		value == null
			? t('component.not_recorded')
			: format({ kind: 'instant' }, value, { locale: ctx.locale, zone: ctx.tz }) ||
				t('component.not_recorded');
</script>

{#if record === null}
	<RecordShell {ctx} of="photo_evidence" mode="create" {values}>
		<Form
			{ctx}
			of="photo_evidence"
			mode="create"
			{values}
			fields={['job_assignment_id', 'photo']}
		/>
	</RecordShell>
{:else}
	<RecordShell
		{ctx}
		of="photo_evidence"
		id={record.id}
		{...controllerRecord != null
			? {
					subtitle: enum_text(controllerRecord.inspection, {
						t: tk,
						model: 'photo_evidence',
						field: 'inspection'
					})
				}
			: {}}
	>
		{#snippet children(shown)}
			{#if shown.mode !== 'create'}
				{@const r = shown.record}
				{@const cr = controllerRecord}
				{@const flags = cr?.flags ?? []}
				{@const inspection = cr?.inspection}
				{@const hasMissingGps = flags.includes('missing_geolocation')}
				{@const hasLocationMismatch = flags.includes('location_mismatch')}
				<Split
					ratio="half"
					collapse="switch"
					collapse_at="compact"
					size="fill"
					gap="md"
					switch_labels={[
						t('models.photo_evidence.singular'),
						controllerCtx !== null ? t('component.evidence_facts') : t('component.photo_details')
					]}
				>
					{#snippet start()}
						<Scroll name={t('models.photo_evidence.singular')} size="fill">
							<Stack gap="sm">
								<button
									type="button"
									class="w-full rounded-md text-left transition-transform active:scale-[0.99]"
									aria-label={t('component.open_photo', { name: r.photo.name })}
									onclick={() =>
										(opened = {
											name: r.photo.name,
											url: ctx.file_url(r.photo, { preview: 1024 }),
											original_url: ctx.file_url(r.photo)
										})}
								>
									<Frame ratio="landscape" class="rounded-md border border-border bg-card">
										<Image
											src={ctx.file_url(r.photo, { preview: 1024 })}
											alt={r.photo.name}
											class="size-full"
											image_class="size-full object-contain"
										/>
									</Frame>
								</button>
								<p class="truncate text-meta">{r.photo.name}</p>
							</Stack>
						</Scroll>
					{/snippet}
					{#snippet end()}
						<Scroll name={t('component.evidence_facts')} size="fill">
							<Stack gap="md">
								{#if controllerCtx !== null && cr != null && inspection != null}
									<Section
										first
										icon="lucide:shield-check"
										name="integrity"
										title={t('component.evidence_facts')}
									>
										<Stack gap="md">
											<Grid as="dl" minimum="compact" gap="sm">
												<Stack gap="xs">
													<dt class="text-label text-muted-foreground">{t('component.status')}</dt>
													<dd>
														<Inline gap="xs" align="center" role="status">
															<Badge variant={inspectionVariant(inspection)}>
																{enum_text(inspection, {
																	t: tk,
																	model: 'photo_evidence',
																	field: 'inspection'
																})}
															</Badge>
															{#if inspection === 'pending'}
																<Spinner class="size-3.5 shrink-0" />
																<span class="sr-only">
																	{t('component.photo_inspection_running')}
																</span>
															{:else if inspection === 'failed'}
																<Popover.Root>
																	<Popover.Trigger>
																		{#snippet child({ props })}
																			<Button
																				{...props}
																				variant="ghost"
																				size="icon"
																				class="text-destructive"
																				aria-label={t(
																					'models.photo_evidence.fields.inspection.failed'
																				)}
																			>
																				<Icon name="lucide:info" class="size-4" />
																			</Button>
																		{/snippet}
																	</Popover.Trigger>
																	<Popover.Content max_width={384} class="text-sm wrap-anywhere">
																		{cr.inspection_failure_reason ?? t('component.not_recorded')}
																	</Popover.Content>
																</Popover.Root>
															{/if}
														</Inline>
													</dd>
												</Stack>
												<Stack gap="xs">
													<dt class="text-label text-muted-foreground">
														{t('component.photo_filed_at')}
													</dt>
													<dd class="text-sm">{formatInstant(r.created_at)}</dd>
												</Stack>
												{#if inspection === 'inspected'}
													<Stack gap="xs">
														<dt class="text-label text-muted-foreground">
															{t('component.photo_location_check')}
														</dt>
														<dd>
															{#if hasLocationMismatch}
																<Badge variant="destructive">
																	{t('models.photo_evidence.fields.flags.location_mismatch')}
																</Badge>
															{:else if hasMissingGps}
																<Badge variant="warning">
																	{t('models.photo_evidence.fields.flags.missing_geolocation')}
																</Badge>
															{:else}
																<Badge variant="success">{t('component.photo_location_ok')}</Badge>
															{/if}
														</dd>
													</Stack>
												{/if}
												{#if cr.inspection_failed_at != null}
													<Stack gap="xs">
														<dt class="text-label text-muted-foreground">
															{t('models.photo_evidence.fields.inspection_failed_at')}
														</dt>
														<dd class="text-sm">{formatInstant(cr.inspection_failed_at)}</dd>
													</Stack>
												{/if}
											</Grid>

											<Stack gap="xs">
												<p class="text-label text-muted-foreground">{t('component.match_flags')}</p>
												<Cluster gap="xs">
													{#if flags.length === 0}
														<Badge variant={inspection === 'inspected' ? 'success' : 'outline'}>
															{t('component.photo_no_flags')}
														</Badge>
													{:else}
														{#each flags as flag (flag)}
															<Badge variant={flagVariant(flag)}>
																{enum_text(flag, {
																	t: tk,
																	model: 'photo_evidence',
																	field: 'flags'
																})}
															</Badge>
														{/each}
													{/if}
												</Cluster>
											</Stack>

											{#if matchedRows.length > 0}
												<Stack gap="xs">
													<p class="text-label text-muted-foreground">
														{t('component.photo_matched_duplicates')}
													</p>
													{#each matchedRows as match (match.id)}
														<Surface tone="subtle" padding="xs" radius="control" interactive>
															<Inline
																as="button"
																type="button"
																gap="sm"
																align="center"
																justify="between"
																class="w-full rounded-control text-left active:bg-accent"
																onclick={() => controllerCtx.open('photo_evidence', match.id)}
															>
																<Inline gap="sm" align="center" class="min-w-0">
																	<Image
																		src={ctx.file_url(match.photo, { preview: 512 })}
																		alt={match.photo.name}
																		class="size-12 shrink-0 rounded"
																		image_class="size-full object-cover"
																	/>
																	<Stack gap="xs" class="min-w-0">
																		<p class="truncate text-sm font-medium">{match.photo.name}</p>
																		<p class="truncate text-meta">
																			{match.job_assignment_id === null
																				? t('component.similar_photo_assignment_unavailable')
																				: ctx.text(match.job_assignment_id, 'title')}
																		</p>
																	</Stack>
																</Inline>
																<Icon
																	name="lucide:arrow-up-right"
																	class="size-3.5 shrink-0 text-muted-foreground"
																/>
															</Inline>
														</Surface>
													{/each}
												</Stack>
											{/if}
										</Stack>
									</Section>
								{/if}

								<Form
									{ctx}
									of="photo_evidence"
									mode="view"
									id={r.id}
									record={r}
									readonly
									size="content"
								>
									{#snippet children()}
										<Section
											first={controllerCtx === null || inspection == null}
											icon="lucide:info"
											name="details"
											title={t('component.photo_details')}
										>
											<Grid minimum="compact">
												<Field
													{ctx}
													name="job_assignment_id"
													label={t('component.job_assignment')}
												/>
												{#if r.sender_user_id != null}
													<Field {ctx} name="sender_user_id" />
												{/if}
												<Field {ctx} name="source" />
											</Grid>
										</Section>
									{/snippet}
								</Form>
							</Stack>
						</Scroll>
					{/snippet}
				</Split>
			{/if}
		{/snippet}
	</RecordShell>
{/if}

{#if opened !== null}
	{#await import('../../../../../lib/photo-dialog.svelte') then { default: PhotoDialog }}
		<PhotoDialog {ctx} bind:photo={opened} />
	{/await}
{/if}
