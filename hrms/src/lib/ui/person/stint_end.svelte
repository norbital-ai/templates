<script lang="ts">
	/**
	 * Terminate: a stint's last day and its exit answers, with the final settlement of the person's loans, in one write.
	 */
	import { PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Editor,
		FieldControl,
		Sheet,
		use_act,
		type Kind,
		type Value
	} from '@norbital-ai/ui';
	import { Cluster, Column, Grid, Stack } from '@norbital-ai/ui/layout';
	import { Effect } from 'effect';
	import {
		accountsOf,
		latestLeft
	} from '../../../data/model/employee_profile/employee_balance/service/core.js';
	import type { Json } from '../../foundation.js';
	import { asked } from '../asked.js';
	import { paidPeriods } from '../payroll/paid_period.svelte.js';
	import type { StintRow } from './person_read.svelte.js';
	import { loansRead, outstandingOf, recoverLoans } from './stint_loans.js';

	let { ctx, stint, onclose }: { ctx: PageContext; stint: StintRow; onclose: () => void } =
		$props();
	const t: PageContext['t'] = (key, vars) => ctx.t(key, vars);
	const today = ctx.clock('day').today;
	const paid = paidPeriods(ctx);
	const EXIT_GROUNDS = [
		'RETRENCHMENT',
		'RETIREMENT',
		'RESIGNATION',
		'DISMISSAL',
		'MISCONDUCT_DISMISSAL',
		'END_OF_CONTRACT',
		'MUTUAL',
		'DEATH',
		'UNILATERAL',
		'BREACH_BY_EMPLOYER'
	] as const;
	const EXIT_GROUND: Kind = { kind: 'enum', values: [...EXIT_GROUNDS], optional: true };

	let lastDay = $state<PlainDate | null>(stint.effective_range.to ?? today);
	let finalPayDueOn = $state<PlainDate | null>(stint.final_pay_due_on ?? null);
	let exitGround = $state<(typeof EXIT_GROUNDS)[number] | null>(stint.exit_ground ?? null);
	let encashLeave = $state(stint.encash_leave !== false);
	let note = $state(stint.reason ?? '');
	const ending = use_act(ctx);
	const saving = $derived(ending.pending);
	const dayOf = (next: Value) => (next == null ? null : PlainDate.unsafe(String(next)));

	const held = ctx.query({
		employee_balance: {
			where: { employee_id: { eq: stint.employee_id } },
			fields: ['account'],
			limit: 1
		},
		loan_catalog_entry: {
			where: { employment_id: { eq: stint.id } },
			fields: ['id', 'quantity'],
			limit: 10000
		},
		loan_catalog_entry_repayment: {
			where: { employment_id: { eq: stint.id } },
			fields: ['loan_id', 'amount', 'payroll_run_id'],
			limit: 10000
		}
	});
	const lastDayInvalid = $derived(lastDay === null || lastDay < stint.effective_range.from);
	const leaveDays = $derived(
		latestLeft(accountsOf(held.current?.employee_balance.rows[0]?.account), 'leave', 'ANNUAL_LEAVE')
	);
	const outstandingLoans = $derived(
		outstandingOf(
			held.current?.loan_catalog_entry.rows ?? [],
			held.current?.loan_catalog_entry_repayment.rows ?? []
		)
	);
	const valid = $derived(held.current !== undefined && note.trim() !== '' && !lastDayInvalid);

	function commit() {
		const day = lastDay;
		if (!valid || day === null) return;
		// a last day set or moved in a paid period amends it: HR is asked first, as the contract tab asks
		asked(
			paid.question(
				[stint.effective_range.to, day].map((day) => ({ day, entity: stint.entity_id }))
			),
			() =>
				ending.run(
					Effect.gen(function* () {
						const acts: Record<string, Json> = {
							...recoverLoans(yield* ctx.query(loansRead(stint.id)), stint, day),
							'employment.update': [
								{
									target: { id: stint.id, revision: stint.revision },
									set: {
										effective_range: { from: stint.effective_range.from, to: day },
										reason: note.trim(),
										...(finalPayDueOn === null ? {} : { final_pay_due_on: finalPayDueOn }),
										...(exitGround === null ? {} : { exit_ground: exitGround }),
										encash_leave: encashLeave
									}
								}
							]
						};
						return yield* ctx.act(acts);
					}),
					{
						then: (outcome) => {
							if (outcome.kind === 'committed') onclose();
						}
					}
				)
		);
	}
</script>

{#snippet input(
	name: string,
	label: string,
	kind: Kind,
	value: Value,
	on_change: (next: Value) => void,
	about: { error?: string; help?: string; wide?: boolean } = {}
)}
	<FieldControl id="stint-{name}" {label} {...about}>
		<Editor {ctx} id="stint-{name}" {name} {kind} {value} disabled={saving} {on_change} />
	</FieldControl>
{/snippet}

<Sheet
	open
	on_open_change={(open) => !open && !saving && onclose()}
	title={t('contract.terminate')}
>
	<Stack gap="md">
		<p class="text-sm text-muted-foreground">{t('contract.termination_help')}</p>
		<Grid minimum="compact">
			{@render input(
				'last_day',
				t('contract.last_working_day'),
				{ kind: 'date' },
				lastDay,
				(next) => (lastDay = dayOf(next)),
				lastDayInvalid ? { error: t('contract.last_day_invalid') } : {}
			)}
			{#if outstandingLoans.length > 0}
				<Column span="all">
					<Stack gap="sm">
						<h3 class="font-medium">{t('contract.loan_recovery')}</h3>
						{#each outstandingLoans as item (item.row.id)}
							<p class="text-sm">{t('contract.loan_outstanding', { amount: item.amount })}</p>
						{/each}
						<p class="text-sm text-muted-foreground">{t('contract.recovery_notice')}</p>
					</Stack>
				</Column>
			{/if}
			{@render input(
				'exit_ground',
				t('contract.exit_ground'),
				EXIT_GROUND,
				exitGround,
				(next) => (exitGround = EXIT_GROUNDS.find((ground) => ground === next) ?? null)
			)}
			{@render input(
				'encash_leave',
				t('contract.encash_leave'),
				{ kind: 'bool' },
				encashLeave,
				(next) => (encashLeave = next === true),
				{
					help: encashLeave
						? t('contract.leave_encash_preview', { days: leaveDays })
						: t('contract.leave_not_encashed')
				}
			)}
			{@render input(
				'final_pay_due_on',
				t('contract.final_pay_due'),
				{ kind: 'date' },
				finalPayDueOn,
				(next) => (finalPayDueOn = dayOf(next))
			)}
			<Column span="all">
				{@render input(
					'reason',
					t('contract.reason'),
					{ kind: 'text' },
					note,
					(next) => (note = next == null ? '' : String(next)),
					{ wide: true }
				)}
			</Column>
		</Grid>
		<Cluster gap="sm" justify="end">
			<Button variant="outline" disabled={saving} onclick={onclose}>{t('component.cancel')}</Button>
			<Button disabled={saving || !valid} onclick={commit}>{t('contract.terminate')}</Button>
		</Cluster>
	</Stack>
</Sheet>
