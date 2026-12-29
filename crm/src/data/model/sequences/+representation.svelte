<script lang="ts">
	/**
	 * A sequence: its name and steps, plus a preview of every step rendered for a chosen PIC
	 * using the workspace's sender name and the company's kept potential projects.
	 */
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { RecordView } from '@norbital-ai/ui';
	import {
		Combobox,
		EmptyState,
		FieldControl,
		ReadonlyMarkdown,
		RecordShell
	} from '@norbital-ai/ui';
	import { Scroll, Stack } from '@norbital-ai/ui/layout';
	import {
		bullets,
		leadValues,
		renderSteps,
		VARIABLES
	} from '../../../service/outreach/+service.js';

	let { view, ctx }: { view: RecordView<'sequences'>; ctx: PageContext } = $props();
	const uid = $props.id();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);
	let search = $state('');
	let chosen = $state<{
		readonly contact: Id<'contacts'>;
		readonly company: Id<'companies'> | null;
	} | null>(null);
	const found = $derived(
		ctx.query.contacts({
			name: 'crm',
			where: search.trim() === '' ? {} : { full_name: { like: `%${search.trim()}%` } },
			order_by: { full_name: 'asc' },
			limit: 20
		})
	);
	const options = $derived(
		(found.current?.rows ?? []).map((row) => ({
			value: row.id,
			label: row.full_name,
			...(row.company_id ? { description: row.company_id.name } : {})
		}))
	);
	const lead = $derived(
		chosen === null
			? null
			: ctx.query.contacts({ name: 'crm', where: { id: { eq: chosen.contact } }, limit: 1 })
	);
	const settings = $derived(
		chosen === null ? null : ctx.query.workspace_settings({ name: 'research', limit: 1 })
	);
	const kept = $derived(
		chosen === null
			? null
			: ctx.query.potential_projects(
					// fuselage-check:allow page-read-limit -- one company's kept projects, every one a bullet of the preview
					{
						name: 'row',
						where: {
							company: { in: chosen.company === null ? [] : [chosen.company] },
							status: { eq: 'kept' }
						}
					}
				)
	);
	const pic = $derived(lead?.current?.rows[0]);
	const steps = $derived(
		record === null || pic === undefined
			? []
			: renderSteps(
					record.steps,
					leadValues({
						full_name: pic.full_name,
						company: pic.company_id?.name ?? '',
						projects: bullets(kept?.current?.rows ?? []),
						sender_name: settings?.current?.rows[0]?.sender_name ?? null
					})
				)
	);
</script>

{#snippet preview()}
	<Scroll name={t('sequences.preview')} size="fill" inset>
		<Stack gap="md">
			<FieldControl
				id={`${uid}-contact`}
				label={t('sequences.choose_contact')}
				help={t('sequences.preview_help', {
					variables: VARIABLES.map((name) => `{{${name}}}`).join(' ')
				})}
			>
				<Combobox
					id={`${uid}-contact`}
					{options}
					value={chosen?.contact ?? null}
					on_change={(next) => {
						const row = found.current?.rows.find((one) => one.id === next);
						chosen = next === null ? null : { contact: next, company: row?.company_id?.id ?? null };
					}}
					on_search={(query) => (search = query)}
					status={found.error ? 'failed' : found.loading ? 'loading' : 'idle'}
					placeholder={t('sequences.choose_contact')}
					clearable
				/>
			</FieldControl>
			{#if pic === undefined}
				<EmptyState title={t('sequences.preview_empty')} />
			{:else}
				<Stack gap="md" divided>
					{#each steps as step, index (index)}
						<Stack gap="xs">
							<span class="font-medium text-foreground">
								{t(step.channel === 'call' ? 'sequences.step_call' : 'sequences.step_email', {
									day: step.day_offset
								})}
							</span>
							{#if step.channel === 'email' && step.subject}
								<p class="text-sm font-medium">{step.subject}</p>
							{/if}
							<ReadonlyMarkdown value={step.body} />
						</Stack>
					{/each}
				</Stack>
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
