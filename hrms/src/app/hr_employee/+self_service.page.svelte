<script lang="ts">
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { AppShell, Bound, Cluster, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		Button,
		EmptyState,
		Field,
		Form,
		Icon,
		RecordShell,
		Section,
		Sheet,
		set_ui_text,
		ui_text_for,
		use_act,
		format
	} from '@norbital-ai/ui';
	import { asked } from '../../lib/ui/asked.js';
	import FaceEnrollFlow from '../../lib/ui/person/face_enroll_flow.svelte';
	import ProfileAvatar from '../../data/model/employee_profile/profile_avatar.svelte';
	import { profilePhoto } from '../../data/model/employee_profile/profile_photo.js';
	let { ctx }: { ctx: AppPageContext<'hr_employee', 'self_service'> } = $props();
	// the shell's chrome in the page's locale, with the native virtual-label search described in employee terms
	set_ui_text({ ...ui_text_for(ctx.locale), searchFields: ctx.t('v2.search_records_hint') });

	const clock = ctx.clock('day');
	const today = $derived(clock.today);
	const employee = ctx.query.employee_profile(
		// what the page shows of the viewer and what enrolment targets; the profile tab's shell reads the rest
		{
			name: 'particulars',
			where: { user_id: { eq: { var: 'actor.id' } } },
			omit: ['user_id', 'employment'],
			limit: 1
		}
	);
	const certificates = ctx.query.tax_certificate({
		name: 'personal',
		// fuselage-check:allow page-read-limit -- one person's own certificates, one a year, every one listed
		limit: 1000
	});
	const mine = $derived(
		(certificates.current?.rows ?? [])
			.flatMap(({ id, certificate, filing_id: filing }) =>
				filing === null ? [] : [{ id, certificate, year: filing.year, version: filing.version }]
			)
			.toSorted((a, b) => b.year.localeCompare(a.year) || b.version - a.version)
	);
	const me = $derived(employee.current?.rows[0] ?? null);
	const year = $derived(today.slice(0, 4));
	const confirming = use_act(ctx);
	const confirmedOn = $derived(me?.particulars_confirmed_on);
	const lastConfirmation = $derived(
		confirmedOn == null
			? ''
			: ctx.t('person.particulars_confirmed', {
					date: format({ kind: 'date' }, confirmedOn, { locale: ctx.locale })
				})
	);

	function confirmDetails() {
		if (!me) return;
		const target = { id: me.id, revision: me.revision };
		const requestedYear = year;
		asked(
			{
				title: ctx.t('app.hr_employee.confirm_details_title', { year }),
				body: [lastConfirmation, ctx.t('app.hr_employee.confirm_details_description')]
					.filter(Boolean)
					.join(' '),
				confirm_label: ctx.t('app.hr_employee.confirm_details')
			},
			() => {
				if (requestedYear === year)
					confirming.run(
						ctx.update.employee_profile([{ target, set: { particulars_confirmed_on: today } }])
					);
			}
		);
	}
	let enrolling = $state(false);
	const PROFILE_FIELDS = [
		'name',
		'email',
		'phone',
		'address',
		'date_of_birth',
		'identity_number',
		'gender',
		'birth_city',
		'bank',
		'documents'
	] as const;
</script>

{#snippet confirmation()}
	<span class="flex min-h-8 min-w-0 max-w-full flex-1 items-center pointer-coarse:min-h-11">
		{#if confirmedOn?.slice(0, 4) === year}
			<span class="whitespace-normal text-xs leading-tight text-muted-foreground">
				{lastConfirmation}
			</span>
		{:else}
			<Button disabled={confirming.pending} onclick={confirmDetails}>
				{ctx.t('app.hr_employee.confirm_details')}
			</Button>
		{/if}
	</span>
{/snippet}

{#snippet documents()}
	<Bound size="fill" inset>
		{#if me != null}<RecordShell {ctx} of="employee_profile" id={me.id} footer={confirmation}>
				<Form {ctx} of="employee_profile" mode="update" id={me.id} fields={PROFILE_FIELDS}>
					{#snippet children()}
						<Stack gap="md">
							<Section
								name="self_contact"
								icon="lucide:user-round"
								title={ctx.t('person.section_contact')}
								first
							>
								<Grid minimum="compact">
									{#each ['name', 'email', 'phone', 'address'] as name (name)}<Field
											{ctx}
											{name}
										/>{/each}
								</Grid>
							</Section>
							<Section
								name="self_particulars"
								icon="lucide:id-card"
								title={ctx.t('person.section_particulars')}
							>
								<Grid minimum="compact">
									{#each ['date_of_birth', 'identity_number', 'gender', 'birth_city', 'bank'] as name (name)}<Field
											{ctx}
											{name}
										/>{/each}
								</Grid>
							</Section>
							<Section name="tax_documents" title={ctx.t('annual.my')} icon="lucide:file-check">
								{#if certificates.error}<p role="alert">{certificates.error.message}</p>
								{:else if certificates.loading}<p>{ctx.t('annual.loading')}</p>
								{:else if !mine.length}<p class="text-sm text-muted-foreground">
										{ctx.t('annual.empty')}
									</p>
								{:else}
									<Stack gap="xs">
										{#each mine as item (item.id)}
											<a
												class="flex min-h-11 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent active:bg-muted"
												href={ctx.file_url(item.certificate)}
												download
											>
												<span class="min-w-0 truncate tabular-nums">
													{item.year} · {ctx.t('annual.version')}
													{item.version}
												</span>
												<Icon
													name="lucide:download"
													class="size-4 shrink-0 text-muted-foreground"
												/>
											</a>
										{/each}
									</Stack>
								{/if}
							</Section>
							<Section
								name="self_documents"
								icon="lucide:folder-open"
								title={ctx.t('person.section_documents')}
							>
								<Field {ctx} name="documents" />
							</Section>
						</Stack>
					{/snippet}
				</Form>
			</RecordShell>{/if}
	</Bound>
{/snippet}

<AppShell
	icon="lucide:user-round"
	title={ctx.t('app.hr_employee.title')}
	description={ctx.t('app.hr_employee.description')}
	variant="full"
>
	{#snippet actions()}
		{#if me}
			<Cluster
				gap="md"
				align="center"
				justify="end"
				aria-label={ctx.t('app.hr_employee.my_profile')}
			>
				<Inline gap="sm" class="min-w-0">
					<ProfileAvatar {ctx} name={me.name} photo={profilePhoto(me)} size="md" />
					<Stack gap="none" size="fill" class="min-w-0">
						<span class="truncate text-sm font-medium">{me.name}</span>
					</Stack>
				</Inline>
				<Button
					variant="secondary"
					disabled={(me.face_enrollment_status ?? 'NONE') === 'SUSPENDED'}
					{@attach ctx.ui.landmarks?.anchor('face')}
					onclick={() => (enrolling = true)}
				>
					<Icon name="lucide:scan-face" class="size-3.5" />
					{(me.face_enrollment_status ?? 'NONE') === 'NONE'
						? ctx.t('face.enroll')
						: ctx.t('v2.update_face')}
				</Button>
			</Cluster>
		{/if}
	{/snippet}
	{#if employee.error}
		<p role="alert" class="p-4 text-destructive">{employee.error.message}</p>
	{:else if employee.loading && !me}
		<div
			class="m-4 h-56 animate-pulse rounded-lg bg-muted/40 motion-reduce:animate-none"
			aria-label={ctx.t('component.loading_profile')}
		></div>
	{:else if me}
		{@render documents()}
	{:else}
		<EmptyState title={ctx.t('app.hr_employee.unlinked')} />
	{/if}
	{#if enrolling && me}<Sheet
			open
			on_open_change={(open) => !open && (enrolling = false)}
			title={ctx.t('face.enroll')}
		>
			<FaceEnrollFlow {ctx} record={me} onclose={() => (enrolling = false)} />
		</Sheet>{/if}
</AppShell>
