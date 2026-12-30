<script lang="ts">
	/**
	 * HR view of a person: vertical rail with Profile, Contract, Entries, Cases and Balances tabs.
	 */
	import type { PageContext, RecordView } from '@norbital-ai/fuselage/page';
	import {
		EmptyState,
		Form,
		Field,
		Icon,
		RecordShell,
		Section,
		Surface,
		Table,
		Tabs,
		Button,
		Sheet,
		enum_text,
		format,
		label,
		use_act
	} from '@norbital-ai/ui';
	import { Grid, Inline, Stack, Cluster } from '@norbital-ai/ui/layout';
	import BalanceAdjustment from './balance_adjustment.svelte';
	import BalanceLedger from './balance_ledger.svelte';
	import { jsonObject } from '../../../service/foundation/+service.js';
	import BalanceOverview from './balance_overview.svelte';
	import DatedFamily from '../../../lib/ui/person/dated_family.svelte';
	import { datedFamily } from '../../../lib/ui/person/dated_family.svelte.js';
	import FaceEnrollFlow from '../../../lib/ui/person/face_enroll_flow.svelte';
	import ProfileAvatar from './profile_avatar.svelte';
	import { profilePhoto } from './profile_photo.js';
	import { personRead } from '../../../lib/ui/person/person_read.svelte.js';
	import ProfileContract from './profile_contract.svelte';
	import ProfileFamily from './profile_family.svelte';
	import { LEAVE_SPAN, leaveDatesOf } from '../../../lib/ui/leave_dates.js';
	import { CODE_KIND } from '../../../lib/ui/format/code_kind.js';
	import PaidBadge from '../../../lib/ui/payroll/paid_badge.svelte';
	import { paidPeriods, undatedChanges } from '../../../lib/ui/payroll/paid_period.svelte.js';
	import { listedKindNames } from '../../../lib/ui/format/listed_kind_names.svelte.js';

	type HrProfilePolicies =
		'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval';

	let {
		view,
		ctx
	}: {
		view: RecordView<'employee_profile', HrProfilePolicies>;
		ctx: PageContext<HrProfilePolicies>;
	} = $props();
	const record = $derived(view.mode === 'create' ? null : view.record);
	const t: PageContext['t'] = (key, vars) => ctx.t(key, vars);
	const caseName = listedKindNames(ctx, 'case_kinds', () =>
		read.stints.flatMap((stint) => read.company(stint.entity_id)?.settings_code ?? [])
	);
	let modal = $state<'enroll' | 'adjust' | 'counted' | null>(null);
	const review = use_act(ctx);
	const saving = $derived(review.pending);
	const faceUpdateCtx = $derived(
		ctx.with({
			update: { employee_profile: ['face_templates', 'face_photo', 'face_enrollment_status'] }
		})
	);
	const hrWriteCtx = $derived(ctx.for('entity_hr_controller', 'hr_controller', 'hr_manager'));
	const adjustCtx = $derived(ctx.with({ create: ['ledger_entry'] }));
	const keptFromCtx = $derived(ctx.with({ update: { employee_balance: ['kept_from'] } }));
	function status(value: 'APPROVED' | 'NONE' | 'SUSPENDED') {
		if (record === null || hrWriteCtx === null) return;
		const target = { id: record.id, revision: record.revision };
		review.run(
			hrWriteCtx.update.employee_profile([{ target, set: { face_enrollment_status: value } }])
		);
	}
	const read = personRead(ctx, () => record?.id ?? null);
	const parameters = datedFamily(ctx, 'statutory_parameters', read);
	const paid = paidPeriods(ctx);
	/** The particulars pay is worked out from. */
	const PRICED = ['date_of_birth', 'identity_number', 'gender', 'birth_city'] as const;
	const balance = $derived(
		record == null
			? null
			: ctx.query.employee_balance({
					name: 'row',
					where: { employee_id: { eq: record.id } },
					limit: 1
				})
	);
	const held = $derived(balance?.current?.rows[0]);
	/** The fields the Profile tab's own form edits, including filed documents. */
	const PLAIN = [
		'name',
		'email',
		'phone',
		'address',
		'date_of_birth',
		'identity_number',
		'gender',
		'birth_city',
		'bank',
		'true_as_of',
		'documents'
	] as const;
	const stintIds = $derived(read.stints.map((stint) => stint.id));
	const leave = $derived(
		ctx.query.leave_catalog_entry({ where: { employment_id: { in: stintIds } }, ...LEAVE_SPAN })
	);
	const leaveDates = $derived(leaveDatesOf(ctx, leave.current?.rows ?? []));
</script>

{#snippet general()}
	<Form
		{ctx}
		of="employee_profile"
		mode={view.mode === 'create' ? 'create' : 'update'}
		{...record === null
			? { values: view.mode === 'create' ? view.values : {} }
			: { id: record.id, record }}
		fields={PLAIN}
		writes={parameters.writes}
		validate={parameters.problems}
		confirm={(draft) =>
			paid.question([
				...parameters.changes(),
				...undatedChanges(
					draft,
					PRICED,
					read.stints.map((stint) => stint.entity_id)
				)
			])}
		on_outcome={(outcome) => {
			if (outcome.kind !== 'committed') return;
			parameters.reset();
			if (record) return;
			const created = outcome.records.find((row) => row.model === 'employee_profile');
			if (created) ctx.open('employee_profile', created.id);
		}}
	>
		{#snippet children()}
			<Stack gap="md">
				<Section
					name="person_contact"
					icon="lucide:user-round"
					title={t('person.section_contact')}
					first
				>
					<Stack gap="md">
						{#if record}{@render face()}{/if}
						<Grid minimum="compact">
							{#each ['name', 'email', 'phone', 'address'] as name (name)}<Field
									{ctx}
									{name}
								/>{/each}
						</Grid>
					</Stack>
				</Section>
				<Section
					name="person_particulars"
					icon="lucide:id-card"
					title={t('person.section_particulars')}
				>
					<Grid minimum="compact">
						{#each ['date_of_birth', 'identity_number', 'gender', 'birth_city', 'bank', 'true_as_of'] as name (name)}<Field
								{ctx}
								{name}
							/>{/each}
					</Grid>
					{#if record?.particulars_confirmed_on != null}<p class="text-xs text-muted-foreground">
							{t('person.particulars_confirmed', {
								date: format({ kind: 'date' }, record.particulars_confirmed_on, {
									locale: ctx.locale
								})
							})}
						</p>{/if}
				</Section>
				<Section
					name="person_documents"
					icon="lucide:folder-open"
					title={t('person.section_documents')}
				>
					<Field {ctx} name="documents" />
				</Section>
				{#if record}
					<Section
						name="person_statutory"
						icon="lucide:landmark"
						title={t('models.statutory_parameters.label')}
						hint={t('dated.hint')}
					>
						<DatedFamily {ctx} family={parameters} {read} sections={false} />
					</Section>
					<Section name="person_family" icon="lucide:users" title={t('person.tab_family')}>
						<ProfileFamily {ctx} person={record.id} />
					</Section>
				{/if}
			</Stack>
		{/snippet}
	</Form>
{/snippet}
{#snippet contractTab()}{#if record}<ProfileContract
			{ctx}
			person={record.id}
			{read}
		/>{/if}{/snippet}
{#snippet paidCell({ value }: { value: unknown })}<PaidBadge paid={value != null} {ctx} />{/snippet}
{#snippet leaveDatesCell({ row }: { row: { readonly id: string } })}{leaveDates.get(row.id) ??
		''}{/snippet}
{#snippet leaveEntriesTab()}
	<Table
		{ctx}
		of="leave_catalog_entry"
		key="person-leave"
		where={{ employment_id: { in: stintIds } }}
		order_by={{ created_at: 'desc' }}
		toolbar={{ new: false, title: t('app.leave.title') }}
		columns={[
			{ field: 'catalog_code', kind: CODE_KIND },
			{ field: 'id', label: t('leave.dates'), cell: leaveDatesCell },
			'payroll_run_id'
		]}
	/>
{/snippet}
{#snippet claimEntriesTab()}
	<Table
		{ctx}
		of="claim_catalog_entry"
		key="person-claims"
		where={{ employment_id: { in: stintIds } }}
		order_by={{ incurred_on: 'desc' }}
		toolbar={{ new: false, title: t('app.claims.title') }}
		columns={[
			{ field: 'catalog_code', kind: CODE_KIND },
			'quantity',
			'incurred_on',
			{ field: 'payroll_run_id', cell: paidCell }
		]}
	/>
{/snippet}
{#snippet adhocEntriesTab()}
	<Table
		{ctx}
		of="adhoc_catalog_entry"
		key="person-adhoc"
		where={{ employment_id: { in: stintIds } }}
		order_by={{ incurred_on: 'desc' }}
		toolbar={{ new: false, title: t('app.adhoc.title') }}
		columns={[
			{ field: 'catalog_code', kind: CODE_KIND },
			'description',
			'quantity',
			'incurred_on',
			{ field: 'payroll_run_id', cell: paidCell }
		]}
	/>
{/snippet}
{#snippet loanEntriesTab()}
	<Table
		{ctx}
		of="loan_catalog_entry"
		key="person-loans"
		where={{ employment_id: { in: stintIds } }}
		toolbar={{ new: false, title: t('models.loan_catalog_entry.label') }}
		columns={[{ field: 'catalog_code', kind: CODE_KIND }, 'quantity', 'repayment_period']}
	/>
{/snippet}
{#snippet entriesTab()}{#if record}{#if stintIds.length === 0}<EmptyState
				title={t('person.tab_entries')}
			/>{:else}<Tabs
				tabs={[
					{
						name: 'leave',
						title: t('app.leave.title'),
						icon: 'lucide:calendar-check-2',
						body: leaveEntriesTab
					},
					{
						name: 'claims',
						title: t('app.claims.title'),
						icon: 'lucide:receipt-text',
						body: claimEntriesTab
					},
					{
						name: 'adhoc',
						title: t('app.adhoc.title'),
						icon: 'lucide:hand-coins',
						body: adhocEntriesTab
					},
					{
						name: 'loans',
						title: t('app.loans.title'),
						icon: 'lucide:landmark',
						body: loanEntriesTab
					}
				]}
			/>{/if}{/if}{/snippet}
{#snippet caseCell({ value }: { value: string | undefined })}<span>
		{caseName(value ?? '')}
	</span>{/snippet}
{#snippet casesTab()}{#if record}{#if stintIds.length === 0}<EmptyState
				title={t('app.cases.title')}
			/>{:else}<Table
				{ctx}
				of="workplace_case_catalog_entry"
				key="person-workplace-cases"
				where={{ employment_id: { in: stintIds } }}
				order_by={{ opened_on: 'desc' }}
				toolbar={{
					new: false,
					title: t('app.cases.title')
				}}
				columns={[{ field: 'catalog_code', cell: caseCell }, 'opened_on', 'closed_on']}
			/>{/if}{/if}{/snippet}
{#snippet overviewTab()}{#if held && record}<BalanceOverview
			{ctx}
			account={held.account}
			{read}
			profile={jsonObject(record)}
		/>{/if}{/snippet}
{#snippet ledgerTab()}{#if held}<BalanceLedger
			{ctx}
			balanceId={held.id}
			onadjust={adjustCtx !== null ? () => (modal = 'adjust') : undefined}
			oncounted={keptFromCtx !== null ? () => (modal = 'counted') : undefined}
		/>{/if}{/snippet}
{#snippet finances()}{#if record}{#if held === undefined}<EmptyState
				title={t('v2.balances')}
			/>{:else}<Tabs
				tabs={[
					{
						name: 'overview',
						title: t('balance.overview'),
						icon: 'lucide:scale',
						body: overviewTab
					},
					{ name: 'ledger', title: t('balance.ledger'), icon: 'lucide:list', body: ledgerTab }
				]}
			/>{/if}{/if}{/snippet}
{#snippet face()}{#if record}{@const faceStatus = record.face_enrollment_status ?? 'NONE'}<Surface
			tone="subtle"
			padding="sm"
			radius="control"
		>
			<Cluster gap="sm" align="center" justify="between">
				<Cluster gap="sm" align="center">
					<Icon name="lucide:scan-face" class="size-4 text-muted-foreground" />
					<span class="text-sm">
						{faceStatus === 'NONE'
							? ctx.t('face.empty_title')
							: `${ctx.t('v2.face_status')}: ${label(ctx, 'employee_profile', `face_enrollment_status.${faceStatus}`, enum_text(faceStatus))}`}
					</span>
				</Cluster>
				{#if faceUpdateCtx !== null}
					<Cluster gap="xs">
						<Button
							variant="secondary"
							disabled={saving || faceStatus === 'PENDING' || faceStatus === 'SUSPENDED'}
							onclick={() => (modal = 'enroll')}
						>
							{faceStatus === 'NONE' ? ctx.t('face.enroll') : ctx.t('v2.update_face')}
						</Button>
						{#if hrWriteCtx !== null}
							{#if faceStatus === 'PENDING'}<Button
									disabled={saving}
									onclick={() => status('APPROVED')}
								>
									{ctx.t('v2.approve_face')}
								</Button><Button
									variant="secondary"
									disabled={saving}
									onclick={() => status('NONE')}
								>
									{ctx.t('v2.reject_face')}
								</Button>{:else if faceStatus === 'APPROVED'}<Button
									variant="secondary"
									disabled={saving}
									onclick={() => status('SUSPENDED')}
								>
									{ctx.t('v2.suspend_face')}
								</Button>{:else if faceStatus === 'SUSPENDED'}<Button
									disabled={saving}
									onclick={() => status('APPROVED')}
								>
									{ctx.t('v2.reinstate_face')}
								</Button>{/if}
						{/if}
					</Cluster>
				{/if}
			</Cluster>
		</Surface>{/if}{/snippet}
{#snippet heading()}{#if record}<Inline gap="sm" class="min-w-0">
			<ProfileAvatar {ctx} name={record.name} photo={profilePhoto(record)} size="md" />
			<h1 class="truncate text-heading">{record.name}</h1>
		</Inline>{/if}{/snippet}
<RecordShell
	{ctx}
	of="employee_profile"
	mode={view.mode}
	{...record === null
		? { values: view.mode === 'create' ? view.values : {} }
		: { id: record.id, header: heading }}
>
	{#if record === null}{@render general()}{:else}<Tabs
			orientation="vertical"
			tabs={[
				{ name: 'general', title: t('v2.profile'), icon: 'lucide:user-round', body: general },
				{
					name: 'contract',
					title: t('person.tab_contract'),
					icon: 'lucide:file-signature',
					body: contractTab
				},
				{
					name: 'entries',
					title: t('person.tab_entries'),
					icon: 'lucide:list-checks',
					body: entriesTab
				},
				{
					name: 'cases',
					title: ctx.t('app.cases.title'),
					icon: 'lucide:briefcase-medical',
					body: casesTab
				},
				{ name: 'finances', title: ctx.t('v2.balances'), icon: 'lucide:scale', body: finances }
			]}
		/>{/if}
</RecordShell>
{#if modal === 'adjust' && record && held && adjustCtx !== null}<BalanceAdjustment
		ctx={adjustCtx}
		employeeId={record.id}
		balanceId={held.id}
		onclose={() => (modal = null)}
	/>{/if}
{#if modal === 'counted' && held && keptFromCtx !== null}<Sheet
		open
		on_open_change={(open) => !open && (modal = null)}
		title={t('models.employee_balance.fields.kept_from')}
	>
		<Form
			ctx={keptFromCtx}
			of="employee_balance"
			mode="update"
			id={held.id}
			fields={['kept_from']}
			on_outcome={({ kind }) => {
				if (kind === 'committed') modal = null;
			}}
		/>
	</Sheet>{/if}
{#if modal === 'enroll' && record && faceUpdateCtx !== null}<Sheet
		open
		on_open_change={(open) => !open && (modal = null)}
		title={ctx.t('face.enroll')}
	>
		<FaceEnrollFlow ctx={faceUpdateCtx} {record} onclose={() => (modal = null)} />
	</Sheet>{/if}
