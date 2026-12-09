<script lang="ts">
	/**
	 * The kiosk's manual tab: find a person of the selected entity by name and key one punch on their current
	 * stint. One button, because there is one rule: the first punch of the day is the arrival and every later
	 * one moves the departure (`punchWork` through `roster_entry`, kind MANUAL, which a call-back or ad hoc day may use).
	 */
	import { Effect, FiberSet, type Fiber } from 'effect';
	import { attach } from '@norbital-ai/ui/effect';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { DescriptionHint, Button, Icon, Input } from '@norbital-ai/ui';
	import { create_radio_group } from '@norbital-ai/ui/behaviors';
	import { Center, Cluster, Frame, Inline, Stack } from '@norbital-ai/ui/layout';
	import { punchTime, punchWork, rangeCovers, type PunchResult, type stationFor } from './punch.js';
	import { getErrorMessage } from '../../lib/foundation.js';

	let {
		ctx,
		companyId,
		stationOf,
		ondone,
		onworkingchange
	}: {
		ctx: PageContext;
		companyId: Id<'entity'> | null;
		/** The station as a punch for a person plans it, their day read then; null while the kiosk loads. */
		stationOf: ((employee: Id<'employee_profile'>) => ReturnType<typeof stationFor>) | null;
		ondone: () => void;
		onworkingchange: (value: boolean) => void;
	} = $props();

	type Submission =
		| { readonly status: 'idle' }
		| { readonly status: 'working' }
		| { readonly status: 'done'; readonly tone: 'success' | 'warning'; readonly message: string }
		| { readonly status: 'error'; readonly message: string };
	let term = $state('');
	let chosenId = $state<Id<'employee_profile'> | null>(null);
	let submission = $state<Submission>({ status: 'idle' });
	const peopleQuery = $derived.by(() =>
		companyId == null || term.trim().length < 2
			? null
			: ctx.query({
					employee_profile: {
						output: 'kiosk',
						search: term.trim(),
						fields: ['name', 'email'],
						limit: 20
					}
				})
	);
	const people = $derived(peopleQuery?.current?.employee_profile.rows ?? []);
	const chosen = $derived(people.find((person) => person.id === chosenId) ?? null);
	const peopleGroup = create_radio_group({
		items: () => people.map((person) => person.id),
		value: () => chosenId ?? undefined,
		orientation: 'vertical',
		on_change: (id) => {
			const match = people.find((person) => person.id === id);
			if (match === undefined) return;
			chosenId = match.id;
			submission = { status: 'idle' };
		},
		label: ctx.t('kiosk.search_employee')
	});

	const employmentsQuery = $derived.by(() =>
		chosen === null || companyId == null
			? null
			: ctx.query({
					employment: {
						output: 'kiosk',
						where: {
							employee_id: { eq: chosen.id },
							entity_id: { eq: companyId }
						},
						fields: ['entity_id', 'employee_number', 'effective_range'],
						limit: 1_000
					}
				})
	);
	const employments = $derived(
		(employmentsQuery?.current?.employment.rows ?? []).filter(
			(row) => row.entity_id === companyId && rangeCovers(row.effective_range, ctx.clock().today)
		)
	);
	const employmentsSettled = $derived(
		chosen !== null && companyId != null && !employmentsQuery?.loading
	);
	const companies = $derived.by(() =>
		ctx.query({ entity: { output: 'kiosk', fields: ['name'], limit: 200 } })
	);
	const companyById = $derived(
		new Map((companies?.current?.entity.rows ?? []).map((company) => [company.id, company.name]))
	);

	const acceptPunch = (outcome: PunchResult) => {
		submission =
			outcome.status === 'blocked'
				? {
						status: 'done',
						tone: 'warning',
						message:
							outcome.reason === 'notScheduled'
								? ctx.t('kiosk.not_scheduled_detail')
								: ctx.t('kiosk.manual_refused', {
										reason:
											outcome.reason === 'cooldown'
												? ctx.t('kiosk.too_soon_detail', {
														seconds: Math.ceil(outcome.retryAfterMs / 1000)
													})
												: ctx.t('kiosk.unchanged_detail')
									})
					}
				: {
						status: 'done',
						tone: 'success',
						message: ctx.t('kiosk.manual_recorded', {
							action:
								outcome.status === 'in' ? ctx.t('kiosk.recorded_in') : ctx.t('kiosk.recorded_out'),
							time: punchTime(ctx.locale, outcome.time)
						})
					};
	};

	const failPunch = (failure: unknown) => {
		submission = { status: 'error', message: getErrorMessage(failure) };
	};
	let submit = $state<((effect: Effect.Effect<void>) => Fiber.Fiber<void, never>) | null>(null);
	const ownPunches = attach<HTMLElement>(() =>
		Effect.gen(function* () {
			submit = yield* FiberSet.makeRuntime<never, void, never>();
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					submit = null;
				})
			);
			yield* Effect.never;
		})
	);
	const recordPunch = (employmentId: Id<'employment'>) => {
		const plan = stationOf;
		const employee = chosen?.id;
		if (submission.status === 'working' || submit === null || plan === null || employee == null)
			return;
		submission = { status: 'working' };
		onworkingchange(true);
		submit(
			Effect.flatMap(plan(employee), (station) =>
				punchWork(ctx, station, employmentId, 'MANUAL')
			).pipe(
				Effect.tap((outcome) => Effect.sync(() => acceptPunch(outcome))),
				Effect.catch((failure) => Effect.sync(() => failPunch(failure))),
				Effect.asVoid,
				Effect.ensuring(
					Effect.sync(() => {
						if (submission.status === 'working') submission = { status: 'idle' };
						onworkingchange(false);
					})
				)
			)
		);
	};
</script>

<div {@attach ownPunches} class="contents">
	<Center measure="full" class="max-w-3xl py-6">
		<Stack as="section" gap="lg" class="rounded-md border bg-card p-5 sm:p-7">
			<Inline as="header" align="start" gap="md" class="border-b pb-5">
				<Frame ratio="square" class="size-11 rounded-lg bg-muted">
					<Icon name="lucide:keyboard" class="size-5" />
				</Frame>
				<div>
					<h1 class="text-heading">{ctx.t('kiosk.manual_entry')}</h1>
				</div>
			</Inline>

			<Stack gap="md">
				<Stack gap="sm">
					<div class="flex items-center gap-1">
						<label for="kiosk-person-search" class="text-label">
							{ctx.t('kiosk.search_employee')}
						</label><DescriptionHint text={ctx.t('kiosk.manual_description')} />
					</div>
					<Input
						id="kiosk-person-search"
						type="search"
						disabled={companyId == null}
						placeholder={ctx.t('kiosk.search_employee_placeholder')}
						bind:value={term}
					/>
				</Stack>
				{#if companyId == null}<p class="text-sm text-muted-foreground">
						{ctx.t('kiosk.choose_entity_before_punch')}
					</p>{/if}
				{#if submission.status === 'error'}
					<p role="alert" class="text-sm text-destructive">{submission.message}</p>
				{/if}
				{#if peopleQuery?.error?.message}
					<p role="alert" class="text-sm text-destructive">{peopleQuery?.error?.message}</p>
				{/if}
				{#if term.trim().length >= 2 && !peopleQuery?.loading && people.length === 0}
					<p class="text-sm text-muted-foreground">{ctx.t('kiosk.no_people_match')}</p>
				{/if}
				{#if people.length > 0}
					<Stack
						as="ul"
						gap="none"
						divided
						class="overflow-clip rounded-lg border"
						{...peopleGroup.root_attrs()}
					>
						{#each people as person (person.id)}
							<li>
								<button
									{...peopleGroup.item_attrs(person.id)}
									{@attach peopleGroup.item(person.id)}
									class="w-full px-4 py-3 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring {chosenId ===
									person.id
										? 'bg-muted'
										: ''}"
								>
									<Inline as="span" gap="sm">
										<Frame as="span" ratio="square" class="size-9 rounded-full bg-background">
											<Icon name="lucide:user-round" class="size-4" />
										</Frame>
										<span class="min-w-0 flex-1">
											<span class="block truncate text-sm font-medium">{person.name}</span>
											{#if person.email}
												<span class="block truncate text-meta">{person.email}</span>
											{/if}
										</span>
										{#if chosenId === person.id}
											<Icon name="lucide:check" class="size-4 text-success" />
										{/if}
									</Inline>
								</button>
							</li>
						{/each}
					</Stack>
				{/if}
			</Stack>

			{#if employmentsQuery?.error?.message}
				<p role="alert" class="text-sm text-destructive">{employmentsQuery?.error?.message}</p>
			{/if}
			{#if employmentsSettled && employments.length === 0 && employmentsQuery?.error?.message == null}
				<p class="rounded-lg bg-warning/10 p-4 text-sm text-warning-foreground">
					{ctx.t('kiosk.no_active_contract_in_entity')}
				</p>
			{/if}
			{#if employments.length > 1 || (employmentsQuery?.current?.employment.rows?.length ?? 0) >= 1_000}
				<p role="alert" class="text-sm text-destructive">
					{ctx.t('kiosk.contract_scope_conflict')}
				</p>
			{:else if employments.length === 1}
				<Stack gap="md" class="border-t pt-6">
					<h2 class="text-heading">{ctx.t('kiosk.active_employment')}</h2>
					<Stack gap="none" divided class="overflow-clip rounded-lg border">
						{#each employments as employment (employment.id)}
							<Cluster gap="md" class="p-4">
								<div class="min-w-0 grow basis-48">
									<p class="truncate text-sm font-medium">
										{companyById.get(employment.entity_id) ?? ctx.t('kiosk.entity_unknown')}
									</p>
									<p class="mt-1 font-mono text-meta">{employment.employee_number}</p>
								</div>
								<Button
									disabled={submission.status === 'working' || stationOf === null}
									onclick={() => recordPunch(employment.id)}
								>
									<Icon name="lucide:clock" class="size-4" />
									{ctx.t('kiosk.record_punch')}
								</Button>
							</Cluster>
						{/each}
					</Stack>
				</Stack>
			{/if}

			{#if submission.status === 'done'}
				<Inline
					align="start"
					gap="sm"
					class="rounded-lg p-4 {submission.tone === 'warning'
						? 'bg-warning/10 text-warning-foreground'
						: 'bg-success/10 text-success'}"
					role="status"
				>
					<Icon
						name={submission.tone === 'warning' ? 'lucide:circle-alert' : 'lucide:circle-check'}
						class="mt-0.5 size-5 shrink-0"
					/>
					<p class="text-sm font-medium">{submission.message}</p>
				</Inline>
			{/if}

			<Inline as="footer" justify="end" class="border-t pt-5">
				<Button variant="ghost" onclick={ondone}>
					<Icon name="lucide:arrow-left" class="size-4" />
					{ctx.t('kiosk.back_to_clock')}
				</Button>
			</Inline>
		</Stack>
	</Center>
</div>
