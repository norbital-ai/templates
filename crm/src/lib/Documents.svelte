<script lang="ts">
	/**
	 * The documents of a company or one of its jobs: Google Docs opened in place, files and notes.
	 */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Accordion,
		Button,
		EmptyState,
		Icon,
		ReadonlyMarkdown,
		RecordShell,
		Sheet,
		Show
	} from '@norbital-ai/ui';
	import { Bound, Cover, Grid, Imposter, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { editorOf } from '../service/google_doc/+service.js';
	import GoogleDoc from './GoogleDoc.svelte';

	let {
		ctx,
		company,
		project = null
	}: {
		ctx: PageContext<'crm' | 'sales' | '$approval'>;
		company: Id<'companies'>;
		project?: Id<'projects'> | null;
	} = $props();
	const t = ctx.t;
	const salesCtx = $derived(ctx.for('sales'));
	const read = $derived(
		ctx.query.project_documents({
			name: 'default',
			where: project === null ? { company: { eq: company } } : { project_id: { eq: project } },
			order_by: { created_at: 'asc' },
			limit: 50,
			omit: ['company']
		})
	);
	const documents = $derived(
		(read.current?.rows ?? []).map((row) => ({
			...row,
			editor: row.google_doc === null ? null : editorOf(row.google_doc),
			about: [
				project === null ? row.project_id?.name : undefined,
				row.meeting_notes && row.google_doc !== null ? t('documents.meeting_notes') : undefined
			].filter((part) => part !== undefined)
		}))
	);
	let chosen = $state<string | null>(null);
	const open = $derived(chosen ?? documents[0]?.id ?? '');
	let creating = $state(false);
	const takesNotes = $derived(
		!documents.some(
			(row) =>
				row.meeting_notes && row.google_doc !== null && (row.project_id?.id ?? null) === project
		)
	);
</script>

{#snippet add()}
	{#if salesCtx !== null}
		<Button variant="outline" onclick={() => (creating = true)}>
			<Icon name="lucide:plus" class="size-3.5" />
			{t('documents.new')}
		</Button>
	{/if}
{/snippet}

{#if read.error}
	<EmptyState size="fill" tone="danger" icon="file" title={read.error.message} />
{:else if read.current === undefined}
	<Bound size="fill"><div aria-busy="true"></div></Bound>
{:else if documents.length === 0}
	<EmptyState
		variant="inset"
		size="fill"
		icon="file"
		title={t('documents.none')}
		hint={t('documents.none_hint')}
	>
		{@render add()}
	</EmptyState>
{:else}
	<Bound size="fill" inset>
		<Cover size="fill" gap="sm">
			{#snippet top()}<Inline justify="end">{@render add()}</Inline>{/snippet}
			<Scroll name={t('models.project_documents.label')} size="fill">
				<Accordion.Root type="single" value={open} on_value_change={(id) => (chosen = id)}>
					{#each documents as row (row.id)}
						<Accordion.Item value={row.id}>
							<Grid tracks="minmax(0,1fr) auto" align="center" gap="sm">
								<Accordion.Trigger>
									<Inline align="center" gap="sm" class="min-w-0">
										<Icon
											name={row.editor === null ? 'lucide:file' : 'lucide:file-pen-line'}
											class="size-4 text-muted-foreground"
										/>
										<Stack gap="none" class="min-w-0">
											<span class="truncate">{row.title}</span>
											{#if row.about.length > 0}
												<span class="text-meta truncate font-normal">
													{row.about.join(' · ')}
												</span>
											{/if}
										</Stack>
									</Inline>
								</Accordion.Trigger>
								<Inline gap="none">
									{#if row.editor !== null}
										<Button
											variant="ghost"
											size="icon"
											href={row.editor}
											target="_blank"
											rel="noopener"
											title={t('google_doc.open')}
											aria-label={t('google_doc.open')}
										>
											<Icon name="lucide:external-link" class="size-4" />
										</Button>
									{/if}
									<Button
										variant="ghost"
										size="icon"
										title={t('documents.edit')}
										aria-label={t('documents.edit')}
										onclick={() => ctx.open('project_documents', row.id)}
									>
										<Icon name="lucide:pencil" class="size-4" />
									</Button>
								</Inline>
							</Grid>
							<Accordion.Content reveal="hidden-until-found">
								{#if row.editor !== null}
									<Bound size="viewport" class="relative">
										<Imposter placement="fill">
											<GoogleDoc {ctx} editor={row.editor} name={row.title} />
										</Imposter>
									</Bound>
								{:else}
									<Stack gap="sm">
										{#if row.attachment !== null}
											<Show
												{ctx}
												kind={{ kind: 'file', accept: ['*/*'], max: '20MiB' }}
												value={row.attachment}
												readonly
											/>
										{/if}
										{#if row.markdown_body}<ReadonlyMarkdown value={row.markdown_body} />{/if}
									</Stack>
								{/if}
							</Accordion.Content>
						</Accordion.Item>
					{/each}
				</Accordion.Root>
			</Scroll>
		</Cover>
	</Bound>
{/if}

<Sheet open={creating} on_open_change={(shown) => (creating = shown)} title={t('documents.new')}>
	{#if creating && salesCtx !== null}
		<RecordShell
			ctx={salesCtx}
			of="project_documents"
			mode="create"
			values={{ company, project_id: project, meeting_notes: takesNotes }}
			fields={[
				'title',
				'google_doc',
				'meeting_notes',
				'attachment',
				'markdown_body',
				'kind',
				'received_on'
			]}
			on_done={() => (creating = false)}
		/>
	{/if}
</Sheet>
