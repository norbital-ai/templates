<script lang="ts">
	/**
	 * A contact: their details and one chronological Activities tab.
	 * Hides `company_id` on scoped creates where the parent company is already fixed.
	 */
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import type { RecordSection } from '@norbital-ai/ui';
	import { Button, RecordShell, use_act } from '@norbital-ai/ui';
	import ActivityTimeline from '../../../../lib/ActivityTimeline.svelte';

	let { view, ctx }: { view: ModelRecordView<'contacts'>; ctx: ModelPageContext<'contacts'> } =
		$props();
	const t = ctx.t;
	const salesCtx = $derived(ctx.for('sales'));
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const scopedCompany = $derived(view.mode === 'create' && view.values.company_id != null);
	const contactFields = $derived(
		scopedCompany
			? ([
					'full_name',
					'job_title',
					'email',
					'phone',
					'telegram',
					'slack',
					'discord',
					'is_primary',
					'company_signatory',
					'notes'
				] as const)
			: ([
					'full_name',
					'company_id',
					'job_title',
					'email',
					'phone',
					'telegram',
					'slack',
					'discord',
					'is_primary',
					'company_signatory',
					'notes'
				] as const)
	);
	const sections = $derived<RecordSection[]>([
		{
			name: 'contact',
			icon: 'lucide:contact',
			title: t('models.contacts.singular'),
			fields: [...contactFields]
		},
		{
			name: 'research',
			icon: 'lucide:sparkles',
			title: t('lead.research'),
			fields: ['seniority', 'angle'],
			default_open: false
		}
	]);
	const act = use_act(ctx);
	const removeVoice = (contact: Pick<NonNullable<typeof record>, 'id' | 'revision'>) => {
		if (salesCtx === null) return;
		act.run(
			salesCtx.update.contacts([
				{
					target: { id: contact.id, revision: contact.revision },
					set: {
						voice_embedding: null,
						voice_consent_at: null,
						voice_enrolled_at: null,
						voice_last_match_at: null,
						voice_samples: 0
					}
				}
			])
		);
	};
</script>

{#snippet voice()}
	{#if salesCtx !== null && record !== null && record.voice_samples > 0}
		<span class="text-meta">{t('voice.profile_samples', { count: record.voice_samples })}</span>
		<Button variant="outline" disabled={act.pending} onclick={() => removeVoice(record)}>
			{t('voice.remove')}
		</Button>
	{/if}
{/snippet}

{#snippet activities()}
	{#if record}<ActivityTimeline
			{ctx}
			contact={record.id}
			{...record.company_id ? { company: record.company_id } : {}}
		/>{/if}
{/snippet}

{#if record === null}
	<RecordShell
		{ctx}
		of="contacts"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
		fields={[...contactFields, 'seniority', 'angle']}
		{sections}
	/>
{:else}
	<RecordShell
		{ctx}
		of="contacts"
		id={record.id}
		subtitle={['job_title', 'email']}
		fields={[...contactFields, 'seniority', 'angle']}
		{sections}
		actions={voice}
		tabs={[
			{
				name: 'activities',
				title: t('crm.section.activities'),
				icon: 'lucide:activity',
				body: activities
			}
		]}
	/>
{/if}
