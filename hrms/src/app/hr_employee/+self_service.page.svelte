<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { LEAVE_SPAN, leaveDatesOf } from '../../lib/ui/leave_dates.js';
	import { CODE_KIND } from '../../lib/ui/format/code_kind.js';
	import { moneyKind } from '../../lib/ui/format/money_kind.js';
	import type { Id, Row } from '@norbital-ai/fuselage';
	import { AppShell, Bound, Cluster, Cover, Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import {
		Button,
		Combobox,
		Field,
		FieldControl,
		Form,
		Icon,
		RecordShell,
		Section,
		Sheet,
		Table,
		Tabs,
		set_ui_text,
		ui_text_for,
		use_act,
		format
	} from '@norbital-ai/ui';
	import ClaimRequest from '../../lib/ui/person/claim_request.svelte';
	import LeaveEntryForm from '../../lib/ui/person/leave_entry_form.svelte';
	import WorkCalendar from './work_calendar.svelte';
	import { pageLaws } from '../../lib/ui/law.svelte.js';
	import FaceEnrollFlow from '../../lib/ui/person/face_enroll_flow.svelte';
	import ProfileAvatar from '../../data/model/employee_profile/profile_avatar.svelte';
	import { profilePhoto } from '../../data/model/employee_profile/profile_photo.js';
	let { ctx }: { ctx: PageContext } = $props();
	// the shell's chrome in the page's locale, with the native virtual-label search described in employee terms
	set_ui_text({ ...ui_text_for(ctx.locale), searchFields: ctx.t('v2.search_records_hint') });

	const clock = ctx.clock('day');
	const today = $derived(clock.today);
	const employee = ctx.query({
		// what the page shows of the viewer and what enrolment targets; the profile tab's shell reads the rest
		employee_profile: {
			where: { user_id: { eq: { var: 'actor.id' } } },
			fields: [
				'revision',
				'name',
				'face_photo',
				'face_enrollment_status',
				'particulars_confirmed_on'
			],
			limit: 1
		},
		entity: {
			output: 'self_service',
			fields: ['name', 'settings_code', 'time_zone'],
			limit: 10000
		}
	});
	const me = $derived(employee.current?.employee_profile.rows[0] ?? null);
	const year = $derived(today.slice(0, 4));
	const unconfirmed = $derived(
		me != null && me.particulars_confirmed_on?.slice(0, 4) !== year ? me : null
	);
	const confirming = use_act(ctx);
	const entityById = $derived(
		new Map((employee.current?.entity.rows ?? []).map((row) => [row.id, row]))
	);
	const stints = $derived(
		me == null
			? null
			: ctx.query({
					employment: {
						where: { employee_id: { eq: me.id } },
						fields: ['employee_id', 'entity_id', 'employee_number', 'effective_range'],
						limit: 10000
					}
				})
	);
	const active = $derived(
		(stints?.current?.employment.rows ?? []).filter(
			(row) =>
				row.effective_range.from <= today &&
				(row.effective_range.to == null || row.effective_range.to >= today)
		)
	);
	let chosen = $state<Id<'employment'> | null>(null);
	const employment = $derived(
		active.length === 1 ? active[0] : active.find((row) => row.id === chosen)
	);
	let activeModal = $state<'leave' | 'claim' | 'enroll' | null>(null);
	const employmentId = $derived(employment?.id ?? null);
	const company = $derived(employment == null ? undefined : entityById.get(employment.entity_id));
	const laws = pageLaws(ctx, () => (company == null ? [] : [company.settings_code]));
	const currency = $derived.by(() => {
		const held = laws.on(company?.settings_code, String(today))?.settings.currency;
		return typeof held === 'string' ? held : null;
	});
	const needsChoice = $derived(active.length > 1 && employment == null);
	const noEmployment = $derived(!employee.loading && !stints?.loading && active.length === 0);
	const needsGate = $derived(
		noEmployment || active.length > 1 || employee.error != null || stints?.error != null
	);
	const employmentLabel = (row: { entity_id: Id<'entity'>; employee_number: string }) =>
		`${entityById.get(row.entity_id)?.name ?? ctx.t('app.hr_employee.company_fallback')}${ctx.t('app.hr_employee.employment_affiliation', { number: row.employee_number })}`;
	const choices = $derived(active.map((row) => ({ value: row.id, label: employmentLabel(row) })));
	const mine = $derived(
		employmentId == null
			? { id: { in: [] } }
			: {
					employment_id: {
						in: (stints?.current?.employment.rows ?? [])
							.filter((row) => row.entity_id === employment?.entity_id)
							.map((row) => row.id)
					}
				}
	);
	const leaveRead = $derived(ctx.query({ leave_catalog_entry: { where: mine, ...LEAVE_SPAN } }));
	const leaveDates = $derived(leaveDatesOf(ctx, leaveRead.current?.leave_catalog_entry.rows ?? []));
	const MONEY = $derived(moneyKind(currency));
	const PROFILE_FIELDS = [
		'name',
		'email',
		'phone',
		'location',
		'address',
		'date_of_birth',
		'identity_number',
		'gender',
		'birth_city',
		'bank',
		'documents'
	] as const;
</script>

{#snippet amountCell({
	value
}: {
	value: Row<'claim_catalog_entry'>['quantity'] | undefined;
})}{#if value != null}{format({ kind: 'money' }, value, {
			locale: ctx.locale,
			...(currency == null ? {} : { currency })
		})}{:else}—{/if}{/snippet}

{#snippet leaveDatesCell({ row }: { row: { readonly id: string } })}{leaveDates.get(row.id) ??
		''}{/snippet}

{#snippet gate()}
	{#if employee.error || stints?.error}
		<p role="alert" class="text-sm text-destructive">
			{employee.error?.message ?? stints?.error?.message}
		</p>
	{:else if noEmployment}
		<Stack gap="none" class="rounded-md border bg-card p-4" data-tour-prerequisite>
			<p class="text-sm font-medium">{ctx.t('app.hr_employee.no_active_employment')}</p>
			<p class="text-sm text-muted-foreground">
				{ctx.t('app.hr_employee.no_active_employment_description')}
			</p>
		</Stack>
	{:else if active.length > 1}
		<Cluster class="rounded-md border bg-card p-4" gap="md" align="end" justify="between">
			<Stack gap="none">
				<p class="text-sm font-medium">
					{needsChoice
						? ctx.t('app.hr_employee.choose_employment')
						: ctx.t('app.hr_employee.working_in')}
				</p>
				{#if !needsChoice && employment != null}<p class="text-sm text-muted-foreground">
						{employmentLabel(employment)}
					</p>{/if}
			</Stack>
			<FieldControl
				id="self-service-employment"
				class="w-64"
				label={needsChoice
					? ctx.t('app.hr_employee.working_as')
					: ctx.t('app.hr_employee.switch_employment')}
				help={ctx.t('app.hr_employee.choose_employment_description')}
			>
				<Combobox
					id="self-service-employment"
					options={choices}
					value={employmentId}
					placeholder={ctx.t('app.hr_employee.choose_employment')}
					on_change={(id) => id != null && (chosen = id)}
				/>
			</FieldControl>
		</Cluster>
	{/if}
{/snippet}

{#snippet confirmation()}
	{#if unconfirmed != null}
		{@const { id, revision } = unconfirmed}
		<Bound inset>
			<Cluster class="rounded-md border bg-card p-4" gap="md" align="center" justify="between">
				<Stack gap="none">
					<p class="text-sm font-medium">
						{ctx.t('app.hr_employee.confirm_details_title', { year })}
					</p>
					<p class="text-sm text-muted-foreground">
						{ctx.t('app.hr_employee.confirm_details_description')}
					</p>
				</Stack>
				<Button
					disabled={confirming.pending}
					onclick={() =>
						confirming.run(
							ctx.act({
								'employee_profile.update': [
									{ target: { id, revision }, set: { particulars_confirmed_on: today } }
								]
							})
						)}
				>
					{ctx.t('app.hr_employee.confirm_details')}
				</Button>
			</Cluster>
		</Bound>
	{/if}
{/snippet}

{#snippet home()}
	<Bound size="fill" inset>
		<Stack gap="md" size="fill">
			{@render gate()}
			{#if employee?.loading}
				<div
					class="h-56 animate-pulse rounded-lg bg-muted/40"
					aria-label={ctx.t('component.loading_profile')}
				></div>
			{:else if me != null}
				{#if employment != null && company != null}<WorkCalendar {ctx} {employment} {company} />
				{:else}<Stack gap="none" class="rounded-md border bg-card p-4" data-tour-prerequisite>
						<p class="text-sm font-medium">{ctx.t('app.hr_employee.calendar_unavailable')}</p>
						<p class="text-sm text-muted-foreground">
							{ctx.t('app.hr_employee.calendar_unavailable_hint')}
						</p>
					</Stack>{/if}
			{/if}
		</Stack>
	</Bound>
{/snippet}

{#snippet documents()}
	<Bound size="fill" inset>
		{#if me != null}<RecordShell {ctx} of="employee_profile" id={me.id}>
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
									{#each ['name', 'email', 'phone', 'location', 'address'] as name (name)}<Field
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
								{#if me.particulars_confirmed_on != null}<p class="text-xs text-muted-foreground">
										{ctx.t('person.particulars_confirmed', {
											date: format({ kind: 'date' }, me.particulars_confirmed_on, {
												locale: ctx.locale
											})
										})}
									</p>{/if}
							</Section>
							<Section
								name="self_documents"
								icon="lucide:folder-open"
								title={ctx.t('person.section_documents')}
							>
								<Field {ctx} name="documents" />
							</Section>
							<Section name="self_family" icon="lucide:users" title={ctx.t('person.tab_family')}>
								<Table
									{ctx}
									of="dependant"
									key="my-family"
									where={{ employee_id: { eq: me.id } }}
									toolbar={{ title: false, new: false, actions: false, export: false }}
									columns={['name', 'relation', 'born_on', 'expected_on', 'has_income']}
								/>
							</Section>
						</Stack>
					{/snippet}
				</Form>
			</RecordShell>{/if}
	</Bound>
{/snippet}

{#snippet leave()}
	<Cover gap="md" size="fill" {...needsGate ? { top: gate } : {}}>
		{#if activeModal === 'leave' && employmentId != null && employment?.entity_id != null}
			<Sheet
				open
				on_open_change={(open) => !open && (activeModal = null)}
				title={ctx.t('app.hr_employee.my_leave_title')}
			>
				<LeaveEntryForm
					{ctx}
					entityId={employment.entity_id}
					{employmentId}
					onDone={() => (activeModal = null)}
				/>
			</Sheet>
		{/if}
		<Table
			{ctx}
			of="leave_catalog_entry"
			key="my-leave"
			toolbar={{
				title: ctx.t('app.hr_employee.my_leave_title'),
				actions: false,
				export: false,
				new: employmentId == null ? false : () => (activeModal = 'leave')
			}}
			where={mine}
			order_by={{ created_at: 'desc' }}
			columns={[
				{ field: 'catalog_code', kind: CODE_KIND },
				{ field: 'id', label: ctx.t('leave.dates'), cell: leaveDatesCell }
			]}
		/>
	</Cover>
{/snippet}
{#snippet claims()}
	<Cover gap="md" size="fill" {...needsGate ? { top: gate } : {}}>
		{#if activeModal === 'claim' && employmentId != null && employment != null}<ClaimRequest
				{ctx}
				{employmentId}
				companyId={employment.entity_id}
				onsaved={() => (activeModal = null)}
				onclose={() => (activeModal = null)}
			/>{/if}
		<Table
			{ctx}
			of="claim_catalog_entry"
			key="my-claims"
			toolbar={{
				title: ctx.t('app.hr_employee.my_claims_title'),
				actions: false,
				export: false,
				new: employmentId == null ? false : () => (activeModal = 'claim')
			}}
			where={mine}
			order_by={{ incurred_on: 'desc' }}
			columns={[
				{ field: 'catalog_code', kind: CODE_KIND },
				{ field: 'quantity', label: ctx.t('component.amount'), cell: amountCell },
				{ field: 'incurred_on', label: ctx.t('component.incurred_on') }
			]}
		/>
	</Cover>
{/snippet}
{#snippet loans()}
	<Cover gap="md" size="fill" {...needsGate ? { top: gate } : {}}>
		<Table
			{ctx}
			of="loan_catalog_entry"
			key="my-loans"
			toolbar={{
				title: ctx.t('app.hr_employee.my_loans_title'),
				actions: false,
				export: false,
				new: false
			}}
			where={mine}
			order_by={{ created_at: 'desc' }}
			columns={[
				{ field: 'catalog_code', kind: CODE_KIND },
				{ field: 'quantity', cell: amountCell },
				'repayment_period'
			]}
		/>
	</Cover>
{/snippet}
{#snippet payslips()}
	<Cover gap="md" size="fill" {...needsGate ? { top: gate } : {}}>
		<Table
			{ctx}
			of="payslip"
			key="my-payslips"
			toolbar={{
				title: ctx.t('app.hr_employee.my_payslips_title'),
				actions: false,
				export: false,
				new: false
			}}
			where={mine}
			order_by={{ created_at: 'desc' }}
			columns={[
				{ field: 'payroll_run_id', label: ctx.t('app.hr_employee.pay_run') },
				{ field: 'gross_earnings', label: ctx.t('component.gross'), kind: MONEY },
				{ field: 'total_deductions', label: ctx.t('component.deductions'), kind: MONEY },
				{ field: 'net_pay', label: ctx.t('component.net'), kind: MONEY }
			]}
		/>
	</Cover>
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
				<Inline gap="sm">
					<ProfileAvatar {ctx} name={me.name} photo={profilePhoto(me)} size="md" />
					<Stack gap="none" class="min-w-0 flex-1">
						<span class="text-sm font-medium">{me.name}</span>
						{#if employment}<span class="text-xs text-muted-foreground">
								{employment.employee_number} · {format(
									{ kind: 'period', of: 'date' },
									employment.effective_range,
									{
										locale: ctx.locale
									}
								)}
							</span>{/if}
					</Stack>
				</Inline>
				<Button
					variant="secondary"
					disabled={(me.face_enrollment_status ?? 'NONE') === 'SUSPENDED'}
					{@attach ctx.ui.landmarks?.anchor('face')}
					onclick={() => (activeModal = 'enroll')}
				>
					<Icon name="lucide:scan-face" class="size-3.5" />
					{(me.face_enrollment_status ?? 'NONE') === 'NONE'
						? ctx.t('face.enroll')
						: ctx.t('v2.update_face')}
				</Button>
			</Cluster>
		{/if}
	{/snippet}
	<Cover gap="none" size="fill" {...unconfirmed == null ? {} : { top: confirmation }}>
		<Tabs
			landmark="tabs"
			tabs={[
				{
					name: 'home',
					title: ctx.t('app.hr_employee.tab_home'),
					icon: 'lucide:user-round',
					body: home
				},
				{ name: 'leave', title: ctx.t('family.leave'), icon: 'lucide:calendar-check', body: leave },
				{ name: 'claim', title: ctx.t('family.claim'), icon: 'lucide:receipt-text', body: claims },
				{ name: 'loan', title: ctx.t('family.loan'), icon: 'lucide:landmark', body: loans },
				{
					name: 'payslip',
					title: ctx.t('app.hr_employee.tab_payslips'),
					icon: 'lucide:badge-dollar-sign',
					body: payslips
				},
				{
					name: 'documents',
					title: ctx.t('app.hr_employee.my_profile'),
					icon: 'lucide:id-card',
					body: documents
				}
			]}
		/>
	</Cover>
	{#if activeModal === 'enroll' && me}<Sheet
			open
			on_open_change={(open) => !open && (activeModal = null)}
			title={ctx.t('face.enroll')}
		>
			<FaceEnrollFlow {ctx} record={me} onclose={() => (activeModal = null)} />
		</Sheet>{/if}
</AppShell>
