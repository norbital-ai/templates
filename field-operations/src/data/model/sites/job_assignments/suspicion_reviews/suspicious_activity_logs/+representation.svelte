<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { type RecordAction, Field, Form, RecordShell, Section, Sheet } from '@norbital-ai/ui';
	import { Grid, Scroll, Stack } from '@norbital-ai/ui/layout';
	import Conversation from '../../../../../../lib/conversation.svelte';
	import EvidenceBasis from '../../../../../../lib/evidence-basis.svelte';
	import SuspicionPanel from '../../../../../../lib/suspicion-panel.svelte';

	let {
		ctx,
		view
	}: {
		ctx: ModelPageContext<'suspicious_activity_logs'>;
		view: ModelRecordView<'suspicious_activity_logs'>;
	} = $props();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const controllerCtx = $derived(ctx.for('field_ops_controller'));
	const isOpen = $derived(record?.status === 'open');
	const linkedReview = $derived(
		record?.review_id == null
			? null
			: ctx.query.suspicion_reviews({
					name: 'row',
					where: { id: { eq: record.review_id } },
					limit: 1
				})
	);
	const reviewBasis = $derived(linkedReview?.current?.rows[0]?.basis ?? null);
	let resolving = $state(false);
	let opened = $state<{ name: string; url: string; original_url?: string } | null>(null);
	const show = (photo: { name: string; url: string; original_url?: string }) => (opened = photo);

	const recordActions = $derived<readonly RecordAction[]>(
		isOpen && controllerCtx !== null
			? [
					{
						key: 'resolve',
						icon: 'lucide:circle-check',
						label: t('component.suspicion_resolve'),
						run: () => {
							resolving = true;
						}
					}
				]
			: []
	);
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
	<RecordShell
		{ctx}
		of="suspicious_activity_logs"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
	>
		<Form
			{ctx}
			of="suspicious_activity_logs"
			mode="create"
			values={view.mode === 'create' ? view.values : {}}
		>
			{#snippet children()}
				<Grid minimum="compact">
					<Field {ctx} name="job_assignment_id" label={t('component.job_assignment')} />
					<Field {ctx} name="evidence_id" />
					<Field {ctx} name="reason" label={t('component.suspicion_judgement')} wide />
				</Grid>
			{/snippet}
		</Form>
	</RecordShell>
{:else}
	<RecordShell
		{ctx}
		of="suspicious_activity_logs"
		id={record.id}
		subtitle={isOpen ? t('component.suspicion_open') : t('component.suspicion_resolved')}
		record_actions={recordActions}
		tabs={[
			{ name: 'evidence', title: t('component.evidence_facts'), body: evidenceTab },
			{ name: 'conversation', title: t('component.conversation'), body: conversationTab }
		]}
	>
		<Stack gap="md">
			<Form {ctx} of="suspicious_activity_logs" mode="view" id={record.id} {record} readonly>
				{#snippet children()}
					<Section
						icon="lucide:gavel"
						first
						name="judgement"
						title={t('component.suspicion_judgement')}
					>
						<Grid minimum="compact">
							<Field {ctx} name="status" />
							<Field {ctx} name="origin" />
							<Field {ctx} name="job_assignment_id" label={t('component.job_assignment')} />
							{#if record.evidence_id != null}
								<Field {ctx} name="evidence_id" />
							{/if}
							{#if record.review_id != null}
								<Field {ctx} name="review_id" />
							{/if}
							<Field {ctx} name="reason" label={t('component.suspicion_judgement')} wide />
						</Grid>
					</Section>

					{#if !isOpen}
						<Section
							icon="lucide:circle-check"
							name="resolution"
							title={t('component.suspicion_resolution')}
						>
							<Grid minimum="compact">
								<Field {ctx} name="resolved_by" />
								<Field {ctx} name="resolved_at" />
								<Field {ctx} name="resolution" label={t('component.suspicion_resolution')} wide />
							</Grid>
						</Section>
					{/if}
				{/snippet}
			</Form>

			{#if reviewBasis != null}
				<Section
					icon="lucide:list-checks"
					name="basis"
					title={t('component.suspicion_basis')}
					default_open={true}
					summary={reviewBasis.assignment.title}
				>
					<EvidenceBasis {ctx} basis={reviewBasis} />
				</Section>
			{/if}
		</Stack>
	</RecordShell>

	<Sheet bind:open={resolving} title={t('component.suspicion_resolution')}>
		{#if resolving && controllerCtx !== null}
			<Form
				ctx={controllerCtx}
				of={{ automation: 'suspicious_activity_logs_resolve' }}
				values={{ finding: [record.id] }}
				fields={['resolution']}
				submit={t('component.suspicion_resolve')}
				on_outcome={(outcome) => outcome.kind === 'committed' && (resolving = false)}
			/>
		{/if}
	</Sheet>
{/if}

{#if opened !== null}
	{#await import('../../../../../../lib/photo-dialog.svelte') then { default: PhotoDialog }}
		<PhotoDialog {ctx} bind:photo={opened} />
	{/await}
{/if}
