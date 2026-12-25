<script lang="ts">
	/**
	 * The documents of a company, its jobs' included, or of one job: a row each, opened in place. One is open at a time,
	 * the first to begin with. A Google Doc takes the height left and stays loaded once opened; a file and a text take
	 * their own.
	 */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Accordion,
		Button,
		EmptyState,
		Icon,
		open_record,
		ReadonlyMarkdown,
		RecordShell,
		Sheet,
		Show
	} from '@norbital-ai/ui';
	import { Bound, Cover, Grid, Inline, Scroll, Stack } from '@norbital-ai/ui/layout';
	import { editorOf } from './google-doc.js';
	import GoogleDoc from './GoogleDoc.svelte';

	let {
		ctx,
		company,
		project = null
	}: { ctx: PageContext; company: Id<'companies'>; project?: Id<'projects'> | null } = $props();
	const t = ctx.t;
	const read = $derived(
		ctx.query({
			project_documents: {
				where: project === null ? { company: { eq: company } } : { project_id: { eq: project } },
				fields: [
					'title',
					'google_doc',
					'meeting_notes',
					'attachment',
					'markdown_body',
					'project_id'
				],
				project_id: { fields: ['name'] },
				order_by: { created_at: 'asc' },
				limit: 50
			}
		})
	);
	const documents = $derived(
		(read.current?.project_documents.rows ?? []).map((row) => ({
			...row,
			editor: row.google_doc === null ? null : editorOf(row.google_doc),
			// a company's list says which job a document belongs to, and any list which ones take the meetings
			about: [
				project === null ? row.project_id?.name : undefined,
				row.meeting_notes && row.google_doc !== null ? t('documents.meeting_notes') : undefined
			].filter((part) => part !== undefined)
		}))
	);
	/** The row the viewer opened, or `''` once they closed it; until they choose, the first. */
	let chosen = $state<string | null>(null);
	const open = $derived(chosen ?? documents[0]?.id ?? '');
	let creating = $state(false);
	/** The first Google Doc of a company or a job takes its meetings, until someone says otherwise. */
	const takesNotes = $derived(
		!documents.some(
			(row) =>
				row.meeting_notes && row.google_doc !== null && (row.project_id?.id ?? null) === project
		)
	);
</script>

{#snippet add()}
	<Button variant="outline" onclick={() => (creating = true)}>
		<Icon name="lucide:plus" class="size-3.5" />
		{t('documents.new')}
	</Button>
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
				<Accordion.Root
					type="single"
					value={open}
					on_value_change={(id) => (chosen = id)}
					class="flex min-h-full flex-col"
				>
					{#each documents as row (row.id)}
						{@const fills = row.editor !== null && open === row.id}
						<Accordion.Item value={row.id} class={fills ? 'flex min-h-96 flex-1 flex-col' : ''}>
							<Grid tracks="minmax(0,1fr) auto" align="center" gap="sm">
								<Accordion.Trigger class="py-2">
									<span class="flex min-w-0 flex-1 items-center gap-2">
										<Icon
											name={row.editor === null ? 'lucide:file' : 'lucide:file-pen-line'}
											class="size-4 shrink-0 text-muted-foreground"
										/>
										<span class="min-w-0">
											<span class="block truncate">{row.title}</span>
											{#if row.about.length > 0}
												<span class="text-meta block truncate font-normal">
													{row.about.join(' · ')}
												</span>
											{/if}
										</span>
									</span>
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
										onclick={() => open_record('project_documents', row.id)}
									>
										<Icon name="lucide:pencil" class="size-4" />
									</Button>
								</Inline>
							</Grid>
							<Accordion.Content
								reveal="hidden-until-found"
								class={fills ? 'relative min-h-0 flex-1' : ''}
							>
								{#if row.editor !== null}
									<div class="absolute inset-0 pb-2">
										<GoogleDoc {ctx} editor={row.editor} name={row.title} />
									</div>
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
	{#if creating}
		<RecordShell
			{ctx}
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
