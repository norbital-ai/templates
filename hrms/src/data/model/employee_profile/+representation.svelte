<script lang="ts">
	/**
	 * A person: HR gets the full multi-tab record (`ProfileHr`); staff opening their own profile get their
	 * self-service fields and face enrollment; kiosk sees the display name read-only.
	 */
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Field,
		Form,
		Icon,
		RecordShell,
		Section,
		Sheet,
		Surface,
		enum_text,
		format,
		label
	} from '@norbital-ai/ui';
	import { Cluster, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import FaceEnrollFlow from '../../../lib/ui/person/face_enroll_flow.svelte';
	import ProfileAvatar from './profile_avatar.svelte';
	import ProfileHr from './profile_hr.svelte';
	import { profilePhoto } from './profile_photo.js';

	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'employee_profile'>;
		ctx: ModelPageContext<'employee_profile'>;
	} = $props();

	const mode = $derived(
		ctx.match({
			hr: ['admin', 'manager', 'entity_hr_controller', 'hr_controller', 'hr_manager', '$approval'],
			self: ['employee', 'requester', 'supervisor', 'team_leader'],
			kiosk: ['kiosk']
		})
	);
	let enrolling = $state(false);
	const SELF_FIELDS = [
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

{#if mode.kind === 'hr'}
	<ProfileHr ctx={mode.ctx} view={view.for(mode.ctx)} />
{:else if mode.kind === 'self'}
	{@const selfView = view.for(mode.ctx)}
	{@const selfCtx = mode.ctx}
	{#if selfView.mode !== 'create'}
		{@const record = selfView.record}
		{@const faceStatus = record.face_enrollment_status ?? 'NONE'}
		{#snippet selfHeading()}
			<Inline gap="sm" class="min-w-0">
				<ProfileAvatar ctx={selfCtx} name={record.name} photo={profilePhoto(record)} size="md" />
				<h1 class="truncate text-heading">{record.name}</h1>
			</Inline>
		{/snippet}
		<RecordShell
			ctx={selfCtx}
			of="employee_profile"
			mode={selfView.mode}
			id={record.id}
			header={selfHeading}
		>
			<Form
				ctx={selfCtx}
				of="employee_profile"
				mode="update"
				id={record.id}
				{record}
				fields={SELF_FIELDS}
			>
				{#snippet children()}
					<Stack gap="md">
						<Section
							name="person_contact"
							icon="lucide:user-round"
							title={selfCtx.t('person.section_contact')}
							first
						>
							<Stack gap="md">
								<Surface tone="subtle" padding="sm" radius="control">
									<Cluster gap="sm" align="center" justify="between">
										<Cluster gap="sm" align="center">
											<Icon name="lucide:scan-face" class="size-4 text-muted-foreground" />
											<span class="text-sm">
												{faceStatus === 'NONE'
													? selfCtx.t('face.empty_title')
													: `${selfCtx.t('v2.face_status')}: ${label(selfCtx, 'employee_profile', `face_enrollment_status.${faceStatus}`, enum_text(faceStatus))}`}
											</span>
										</Cluster>
										<Button
											variant="secondary"
											disabled={faceStatus === 'PENDING' || faceStatus === 'SUSPENDED'}
											onclick={() => (enrolling = true)}
										>
											{faceStatus === 'NONE'
												? selfCtx.t('face.enroll')
												: selfCtx.t('v2.update_face')}
										</Button>
									</Cluster>
								</Surface>
								<Grid minimum="compact">
									{#each ['name', 'email', 'phone', 'address'] as name (name)}<Field
											ctx={selfCtx}
											{name}
										/>{/each}
								</Grid>
							</Stack>
						</Section>
						<Section
							name="person_particulars"
							icon="lucide:id-card"
							title={selfCtx.t('person.section_particulars')}
						>
							<Grid minimum="compact">
								{#each ['date_of_birth', 'identity_number', 'gender', 'birth_city', 'bank'] as name (name)}<Field
										ctx={selfCtx}
										{name}
									/>{/each}
							</Grid>
							{#if record.particulars_confirmed_on != null}
								<p class="text-xs text-muted-foreground">
									{selfCtx.t('person.particulars_confirmed', {
										date: format({ kind: 'date' }, record.particulars_confirmed_on, {
											locale: selfCtx.locale
										})
									})}
								</p>
							{/if}
						</Section>
						<Section
							name="person_documents"
							icon="lucide:folder-open"
							title={selfCtx.t('person.section_documents')}
						>
							<Field ctx={selfCtx} name="documents" />
						</Section>
					</Stack>
				{/snippet}
			</Form>
		</RecordShell>
		{#if enrolling}
			<Sheet
				open
				on_open_change={(open) => !open && (enrolling = false)}
				title={selfCtx.t('face.enroll')}
			>
				<FaceEnrollFlow ctx={selfCtx} {record} onclose={() => (enrolling = false)} />
			</Sheet>
		{/if}
	{/if}
{:else}
	{@const kioskView = view.for(mode.ctx)}
	{#if kioskView.mode !== 'create'}
		<RecordShell ctx={mode.ctx} of="employee_profile" mode="view" id={kioskView.record.id}>
			<Form
				ctx={mode.ctx}
				of="employee_profile"
				mode="view"
				id={kioskView.record.id}
				record={kioskView.record}
				readonly
			>
				{#snippet children()}
					<Field ctx={mode.ctx} name="name" />
				{/snippet}
			</Form>
		</RecordShell>
	{/if}
{/if}
