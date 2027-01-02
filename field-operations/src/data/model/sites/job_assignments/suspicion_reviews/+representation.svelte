<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { EmptyState, Field, Form, RecordShell, Section } from '@norbital-ai/ui';
	import { Column, Grid, Scroll } from '@norbital-ai/ui/layout';
	import Conversation from '../../../../../lib/conversation.svelte';
	import EvidenceBasis from '../../../../../lib/evidence-basis.svelte';
	import SuspicionPanel from '../../../../../lib/suspicion-panel.svelte';

	let {
		ctx,
		view
	}: {
		ctx: ModelPageContext<'suspicion_reviews'>;
		view: ModelRecordView<'suspicion_reviews'>;
	} = $props();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);
	let opened = $state<{ name: string; url: string; original_url?: string } | null>(null);
	const show = (photo: { name: string; url: string; original_url?: string }) => (opened = photo);
</script>

{#snippet evidenceTab()}
	{#if record}
		<Scroll name={t('component.evidence_facts')} size="fill" inset>
			<SuspicionPanel {ctx} job={record.job_assignment_id} on_open={show} findings={false} />
		</Scroll>
	{/if}
{/snippet}

{#snippet conversationTab()}
	{#if record}
		<Conversation {ctx} job={record.job_assignment_id} on_open={show} />
	{/if}
{/snippet}

{#if record == null}
	<EmptyState title={t('component.suspicion_review_read_only')} />
{:else}
	<RecordShell
		{ctx}
		of="suspicion_reviews"
		id={record.id}
		subtitle={record.suspicious
			? t('component.suspicion_review_flagged')
			: t('component.suspicion_review_clear')}
		tabs={[
			{ name: 'evidence', title: t('component.evidence_facts'), body: evidenceTab },
			{
				name: 'conversation',
				title: t('component.conversation'),
				count: record.basis.communications.length || null,
				body: conversationTab
			}
		]}
	>
		<Form {ctx} of="suspicion_reviews" mode="view" id={record.id} {record} readonly>
			{#snippet children()}
				<Section
					icon="lucide:search-check"
					first
					name="review"
					title={t('models.suspicion_reviews.singular')}
				>
					<Grid minimum="compact">
						<Field {ctx} name="suspicious" />
						<Field {ctx} name="job_assignment_id" />
						<Field {ctx} name="evidence_id" />
						<Field {ctx} name="reviewed_at" />
						<Field {ctx} name="model" />
						<Field {ctx} name="reason" wide />
					</Grid>
				</Section>
				<Section
					icon="lucide:list-checks"
					name="basis"
					title={t('component.section_basis')}
					default_open={true}
					summary={record.basis.assignment.title}
				>
					<Column span="all">
						<EvidenceBasis {ctx} basis={record.basis} />
					</Column>
				</Section>
			{/snippet}
		</Form>
	</RecordShell>
{/if}

{#if opened !== null}
	{#await import('../../../../../lib/photo-dialog.svelte') then { default: PhotoDialog }}
		<PhotoDialog {ctx} bind:photo={opened} />
	{/await}
{/if}
