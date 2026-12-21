<script lang="ts">
	/**
	 * A sequence: its name and steps (the native list editor: day offset, channel, subject, body), and a preview of
	 * every step rendered for a chosen PIC with the same helpers Apollo's copy is made with: their first name, company,
	 * the company's kept potential projects as bullets and the sender from Settings.
	 */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { RecordView } from '@norbital-ai/ui';
	import { Combobox, EmptyState, ReadonlyMarkdown, RecordShell } from '@norbital-ai/ui';
	import { Scroll, Stack } from '@norbital-ai/ui/layout';
	import { bullets, leadValues, renderSteps, VARIABLES } from '../../../lib/outreach.js';
	let { view, ctx }: { view: RecordView<'sequences'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);
	let search = $state('');
	/** The PIC picked for the preview, and the company their search row names. */
	let chosen = $state<{
		readonly contact: Id<'contacts'>;
		readonly company: Id<'companies'> | null;
	} | null>(null);
	const found = $derived(
		ctx.query({
			contacts: {
				output: 'crm',
				where: search.trim() === '' ? {} : { full_name: { like: `%${search.trim()}%` } },
				fields: ['full_name'],
				order_by: { full_name: 'asc' },
				limit: 20,
				company_id: { fields: ['name'] }
			}
		})
	);
	const options = $derived(
		(found.current?.contacts.rows ?? []).map((row) => ({
			value: row.id,
			label: row.full_name,
			...(row.company_id ? { description: row.company_id.name } : {})
		}))
	);
	const lead = $derived(
		chosen === null
			? null
			: ctx.query({
					contacts: {
						output: 'crm',
						where: { id: { eq: chosen.contact } },
						fields: ['full_name', 'company_id'],
						limit: 1,
						company_id: { fields: ['name'] }
					},
					outreach_settings: { fields: ['sender_name'], limit: 1 },
					// fuselage-check:allow page-read-limit -- one company's kept projects, every one a bullet of the preview
					potential_projects: {
						where: {
							company: { in: chosen.company === null ? [] : [chosen.company] },
							status: { eq: 'kept' }
						},
						fields: ['summary', 'rank', 'status']
					}
				})
	);
	const contact = $derived(lead?.current?.contacts.rows[0]);
	const company = $derived(contact?.company_id ?? null);
	const steps = $derived(
		record === null || contact === undefined
			? []
			: renderSteps(
					record.steps,
					leadValues({
						full_name: contact.full_name,
						company: company?.name ?? '',
						projects: bullets(lead?.current?.potential_projects.rows ?? []),
						sender_name: lead?.current?.outreach_settings.rows[0]?.sender_name ?? null
					})
				)
	);
</script>

{#snippet preview()}
	<Scroll name={t('sequences.preview')} size="fill" inset>
		<Stack gap="md" class="py-3">
			<p class="text-sm text-muted-foreground">
				{t('sequences.preview_help', {
					variables: VARIABLES.map((name) => `{{${name}}}`).join(' ')
				})}
			</p>
			<Combobox
				{options}
				value={chosen?.contact ?? null}
				on_change={(next) => {
					const row = found.current?.contacts.rows.find((one) => one.id === next);
					chosen = next === null ? null : { contact: next, company: row?.company_id?.id ?? null };
				}}
				on_search={(query) => (search = query)}
				status={found.error ? 'failed' : found.loading ? 'loading' : 'idle'}
				placeholder={t('sequences.choose_contact')}
				clearable
			/>
			{#if contact === undefined}
				<EmptyState title={t('sequences.preview_empty')} />
			{:else}
				{#each steps as step, index (index)}
					<Stack gap="xs">
						<span class="font-medium text-foreground">
							{t(step.channel === 'call' ? 'sequences.step_call' : 'sequences.step_email', {
								day: step.day_offset
							})}
						</span>
						{#if step.channel === 'email' && step.subject}<p class="text-sm font-medium">
								{step.subject}
							</p>{/if}
						<ReadonlyMarkdown value={step.body} />
					</Stack>
				{/each}
			{/if}
		</Stack>
	</Scroll>
{/snippet}
{#if record === null}
	<RecordShell
		{ctx}
		of="sequences"
		mode="create"
		values={view.mode === 'create' ? view.values : {}}
		fields={['name', 'steps']}
	/>
{:else}
	<RecordShell
		{ctx}
		of="sequences"
		id={record.id}
		fields={['name', 'steps']}
		tabs={[{ name: 'preview', title: t('sequences.preview'), icon: 'lucide:eye', body: preview }]}
	/>
{/if}
