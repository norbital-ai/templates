<script lang="ts">
	/**
	 * One photo evidence item: side-by-side image viewer beside its provenance and, for controllers,
	 * its extracted integrity metadata (inspection status, flags, GPS/location check, failure reason,
	 * and matched duplicate evidence across other assignments).
	 */
	import { id_of, type Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Popover,
		Badge,
		enum_text,
		Field,
		Form,
		format,
		Icon,
		Image,
		open_record,
		RecordShell,
		Section,
		Spinner,
		Surface,
		type BadgeVariant,
		type RecordView
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Inline, Scroll, Split, Stack } from '@norbital-ai/ui/layout';
	import { Option, Schema } from 'effect';
	import { isMessageKey } from '../../../../../lib/format.js';
	import PhotoDialog from '../../../../../lib/photo-dialog.svelte';

	let { ctx, view }: { ctx: PageContext; view: RecordView<'photo_evidence'> } = $props();
	const t = ctx.t;
	const tk = (key: string) => (isMessageKey(key) ? ctx.t(key) : key);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const values = $derived(view.mode === 'create' ? view.values : {});
	const isController = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) ||
			ctx.policies.includes('field_ops_controller')
	);

	let opened = $state<{ name: string; url: string } | null>(null);

	const decodeEvidenceId = Schema.decodeUnknownOption(id_of('photo_evidence'));
	const matchedIds = $derived<readonly Id<'photo_evidence'>[]>(
		!isController || record === null
			? []
			: (record.matched_evidence_ids ?? []).flatMap((raw) => {
					const parsed = Option.getOrUndefined(decodeEvidenceId(raw));
					return parsed === undefined ? [] : [parsed];
				})
	);
	const matchedQuery = $derived(
		matchedIds.length === 0
			? null
			: ctx.query({
					photo_evidence: {
						where: { id: { in: matchedIds } },
						fields: ['photo', 'flags', 'job_assignment_id'],
						job_assignment_id: { fields: ['title'] },
						limit: 25
					}
				})
	);
	const matchedRows = $derived(matchedQuery?.current?.photo_evidence.rows ?? []);

	const inspectionVariant = (
		state: 'pending' | 'claimed' | 'inspected' | 'failed'
	): BadgeVariant => {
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
		{...isController && record.inspection != null
			? {
					subtitle: enum_text(record.inspection, {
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
				{@const flags = r.flags ?? []}
				{@const inspection = r.inspection}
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
						isController ? t('component.evidence_facts') : t('component.photo_details')
					]}
				>
					{#snippet start()}
						<Scroll name={t('models.photo_evidence.singular')} size="fill">
							<Stack gap="sm">
								<button
									type="button"
									class="w-full text-left"
									aria-label={t('component.open_photo', { name: r.photo.name })}
									onclick={() =>
										(opened = {
											name: r.photo.name,
											url: ctx.file_url(r.photo)
										})}
								>
									<Image
										src={ctx.file_url(r.photo, { preview: 1024 })}
										alt={r.photo.name}
										class="w-full rounded-md border border-border bg-card"
										image_class="h-auto w-full object-contain"
									/>
								</button>
								<p class="truncate text-meta">{r.photo.name}</p>
							</Stack>
						</Scroll>
					{/snippet}
					{#snippet end()}
						<Scroll name={t('component.evidence_facts')} size="fill">
							<Stack gap="md">
								{#if isController && inspection != null}
									<Section
										first
										icon="lucide:shield-check"
										name="integrity"
										title={t('component.evidence_facts')}
									>
										<Stack gap="md">
											<Grid as="dl" minimum="compact" gap="sm">
												<div>
													<dt class="text-xs text-muted-foreground">{t('component.status')}</dt>
													<dd class="pt-1">
														<Inline
															gap="xs"
															align="center"
															role="status"
															class="h-8 pointer-coarse:h-11"
														>
															<Badge variant={inspectionVariant(inspection)}>
																{enum_text(inspection, {
																	t: tk,
																	model: 'photo_evidence',
																	field: 'inspection'
																})}
															</Badge>

															{#if inspection === 'pending' || inspection === 'claimed'}
																<Spinner class="size-3.5 shrink-0" />
																<span class="sr-only">
																	{t('component.photo_inspection_running')}
																</span>
															{:else if inspection === 'failed'}
																<Popover.Root>
																	<Popover.Trigger
																		aria-label={t('models.photo_evidence.fields.inspection.failed')}
																		class="text-destructive"
																	>
																		<Icon name="lucide:info" class="size-4" />
																	</Popover.Trigger>
																	<Popover.Content max_width={384} class="text-sm wrap-anywhere">
																		{r.inspection_failure_reason ?? t('component.not_recorded')}
																	</Popover.Content>
																</Popover.Root>
															{/if}
														</Inline>
													</dd>
												</div>
												<div>
													<dt class="text-xs text-muted-foreground">
														{t('component.photo_filed_at')}
													</dt>
													<dd class="pt-1 text-sm">{formatInstant(r.created_at)}</dd>
												</div>
												{#if inspection === 'inspected'}
													<div>
														<dt class="text-xs text-muted-foreground">
															{t('component.photo_location_check')}
														</dt>
														<dd class="pt-1">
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
													</div>
												{/if}
												{#if r.inspection_failed_at != null}
													<div>
														<dt class="text-xs text-muted-foreground">
															{t('models.photo_evidence.fields.inspection_failed_at')}
														</dt>
														<dd class="pt-1 text-sm">{formatInstant(r.inspection_failed_at)}</dd>
													</div>
												{/if}
											</Grid>

											<div>
												<p class="text-xs text-muted-foreground">{t('component.match_flags')}</p>
												<Cluster gap="xs" class="pt-1.5">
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
											</div>

											{#if matchedRows.length > 0}
												<Stack gap="xs">
													<p class="text-xs text-muted-foreground">
														{t('component.photo_matched_duplicates')}
													</p>
													{#each matchedRows as match (match.id)}
														<Surface tone="subtle" padding="xs" radius="control">
															<Inline
																as="button"
																type="button"
																gap="sm"
																align="center"
																class="w-full text-left"
																onclick={() => open_record('photo_evidence', match.id)}
															>
																<Image
																	src={ctx.file_url(match.photo, { preview: 512 })}
																	alt={match.photo.name}
																	class="size-12 shrink-0 rounded"
																	image_class="size-full object-cover"
																/>
																<div class="min-w-0 flex-1">
																	<p class="truncate text-xs font-medium">{match.photo.name}</p>
																	<p class="truncate text-micro text-muted-foreground">
																		{match.job_assignment_id?.title ??
																			t('component.similar_photo_assignment_unavailable')}
																	</p>
																</div>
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
											first={!isController || inspection == null}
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

<PhotoDialog bind:photo={opened} />
