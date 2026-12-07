<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Field,
		Form,
		Picker,
		ReadonlyMarkdown,
		Sheet,
		format,
		open_record
	} from '@norbital-ai/ui';
	import { Grid, Inline } from '@norbital-ai/ui/layout';
	import type { Id } from '@norbital-ai/fuselage';
	import type { TimelineItem } from './activity-timeline.js';
	let { ctx, messages }: { ctx: PageContext; messages: readonly TimelineItem[] } = $props();
	let visible = $state(20);
	/** The message whose job is being reassigned through `activities_file` (filed manually, kept by the classifier). */
	let reassignment = $state<{
		readonly messageId: string;
		readonly chosenCompany?: Id<'companies'> | null;
	} | null>(null);
	const t = ctx.t;
	const visibleMessages = $derived(messages.slice(0, visible));
	const visibleIds = $derived(visibleMessages.map((message) => message.id));
	const details = $derived(
		visibleIds.length === 0
			? null
			: ctx.query({
					activities: {
						where: { id: { in: visibleIds } },
						fields: ['detail', 'company', 'contact_id', 'project_id'],
						limit: visibleIds.length
					}
				})
	);
	const byId = $derived(
		new Map((details?.current?.activities.rows ?? []).map((row) => [row.id, row]))
	);
</script>

<ol class="conversation">
	{#each visibleMessages as message (message.id)}
		<li>
			<Inline align="center" gap="sm">
				<span>{message.handle ?? message.subject}</span>
				{#if message.direction}<span>
						{t(message.direction === 'outbound' ? 'timeline.outgoing' : 'timeline.incoming')}
					</span>{/if}
				<time datetime={message.occurred_at}>
					{format({ kind: 'instant' }, message.occurred_at, { locale: ctx.locale })}
				</time>
				<Button variant="ghost" onclick={() => open_record('activities', message.id)}>
					{t('timeline.message_details')}
				</Button>
				<Button
					variant="ghost"
					onclick={() => {
						reassignment =
							reassignment?.messageId === message.id ? null : { messageId: message.id };
					}}
				>
					{t('timeline.reassign')}
				</Button>
			</Inline>
			{#if details?.error !== undefined}
				<p role="alert">{t('timeline.message_failed')}</p>
			{:else if details?.current === undefined}
				<p>{t('timeline.loading')}</p>
			{:else}
				{@const record = byId.get(message.id)}
				{#if record !== undefined && reassignment?.messageId === message.id}
					<!-- reassigning is its own view: a sheet with its one Submit, never a form woven into the list -->
					<Sheet
						open
						on_open_change={(open) => !open && (reassignment = null)}
						title={t('timeline.reassign')}
					>
						<Form
							{ctx}
							of={{ automation: 'activities_file' }}
							values={{
								activities: [message.id],
								...(record.company == null ? {} : { company: record.company }),
								...(record.project_id == null ? {} : { project: record.project_id }),
								...(record.contact_id == null ? {} : { contact: record.contact_id })
							}}
							on_outcome={(outcome) => outcome.kind === 'committed' && (reassignment = null)}
						>
							{#snippet children(form)}
								{@const company =
									reassignment?.chosenCompany === undefined
										? record.company
										: reassignment.chosenCompany}
								{@const narrowed =
									company === null ? {} : { where: { company_id: { eq: company } } }}
								<Grid minimum="compact">
									<Field {ctx} name="company">
										{#snippet editor(field)}
											<Picker
												{ctx}
												of="companies"
												id={field.id}
												value={company}
												on_change={(next) => {
													reassignment = { messageId: message.id, chosenCompany: next };
													field.on_change(next);
													// the job and contact belong to the customer: a new customer clears them
													form.set('project', null);
													form.set('contact', null);
												}}
												disabled={field.disabled}
											/>
										{/snippet}
									</Field>
									<Field {ctx} name="project">
										{#snippet editor(field)}
											<Picker
												{ctx}
												of="projects"
												id={field.id}
												value={typeof field.value === 'string' ? field.value : null}
												on_change={field.on_change}
												{...narrowed}
												disabled={field.disabled || company === null}
											/>
										{/snippet}
									</Field>
									<Field {ctx} name="contact">
										{#snippet editor(field)}
											<Picker
												{ctx}
												of="contacts"
												id={field.id}
												value={typeof field.value === 'string' ? field.value : null}
												on_change={field.on_change}
												{...narrowed}
												disabled={field.disabled || company === null}
											/>
										{/snippet}
									</Field>
								</Grid>
							{/snippet}
						</Form>
					</Sheet>
				{/if}
				<ReadonlyMarkdown value={record?.detail ?? ''} />
			{/if}
		</li>
	{/each}
</ol>
{#if visible < messages.length}<Button variant="outline" onclick={() => (visible += 20)}>
		{t('timeline.more_messages')}
	</Button>{/if}

<style>
	.conversation {
		list-style: none;
		padding: 0;
		margin: 0;
	}
	li {
		padding: 12px 0;
		border-top: 1px solid var(--color-border);
	}
	li :global([data-markdown]) {
		font-size: 14px;
		line-height: 1.6;
	}
</style>
