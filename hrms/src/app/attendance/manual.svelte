<script lang="ts">
	/**
	 * The kiosk's manual tab: find a person of the selected entity by name and key one punch for them. One button,
	 * because the server decides what a punch is (`kiosk_punch`): the first of a day arrives, and each one after it
	 * leaves or comes back.
	 */
	import { async_action } from '@norbital-ai/ui/effect';
	import type { Id } from '@norbital-ai/fuselage';
	import type { AppPageContext } from '@norbital-ai/fuselage/page';
	import { toast, DescriptionHint, Button, Combobox, Icon } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { Center, Cluster, Frame, Inline, Stack } from '@norbital-ai/ui/layout';
	import { notRostered, punchTime, stationPeopleSearchRead, type Punch } from './punch.js';
	import { getErrorMessage } from '../../service/foundation/+service.js';

	let {
		ctx,
		companyId,
		ondone
	}: {
		ctx: AppPageContext<'attendance', 'clock'>;
		companyId: Id<'entity'> | null;
		ondone: () => void;
	} = $props();

	let term = $state('');
	let chosen = $state<{
		readonly id: Id<'employee_profile'>;
		readonly name: string;
		readonly numbers: string;
	} | null>(null);
	// one punch at a time: idle, running, answered or failed
	const punch = async_action((who: { employee: Id<'employee_profile'>; entity: Id<'entity'> }) =>
		ctx.run('kiosk_punch', who)
	);
	const peopleQuery = $derived.by(() =>
		companyId == null || term.trim().length < 2
			? null
			: ctx.query.employee_profile(stationPeopleSearchRead(companyId, term.trim()))
	);
	/** Each person found, with their numbers at the station's company alone. */
	const people = $derived(
		(peopleQuery?.current?.rows ?? []).map(({ id, name, employment }) => ({
			id,
			name,
			numbers: employment
				.flatMap((job) => (job.entity_id === companyId ? [job.employee_number] : []))
				.join(' · ')
		}))
	);
	const choose = (id: string | null) => {
		const match = people.find((person) => person.id === id);
		if (match === undefined) return;
		chosen = match;
		punch.reset();
	};

	/** What the station says of the server's answer. */
	const said = (
		answer: Punch
	): { readonly tone: 'success' | 'warning'; readonly message: string } => {
		switch (answer.outcome) {
			case 'too_soon':
				return {
					tone: 'warning',
					message: ctx.t('kiosk.manual_refused', {
						reason: ctx.t('kiosk.too_soon_detail', { seconds: answer.seconds })
					})
				};
			case 'not_rostered':
				return { tone: 'warning', message: notRostered(ctx, answer) };
			case 'not_employed':
				return { tone: 'warning', message: ctx.t('kiosk.no_active_contract_in_entity') };
			default:
				return {
					tone: 'success',
					message: ctx.t('kiosk.manual_recorded', {
						action:
							answer.outcome === 'clocked_in'
								? ctx.t('kiosk.recorded_in')
								: ctx.t('kiosk.recorded_out'),
						time: punchTime(ctx.locale, answer.at)
					})
				};
		}
	};
	watch(
		() => punch.phase,
		(phase) => {
			if (phase.status === 'idle' || phase.status === 'running') return;
			const told =
				phase.status === 'failed'
					? { tone: 'error' as const, message: getErrorMessage(phase.error) }
					: said(phase.value);
			const id = toast[told.tone](told.message);
			return () => toast.dismiss(id);
		}
	);
	watch(
		() => peopleQuery?.error?.message,
		(message) => {
			if (!message) return;
			const id = toast.error(message);
			return () => toast.dismiss(id);
		}
	);
	const record = () => {
		if (chosen !== null && companyId != null) punch.run({ employee: chosen.id, entity: companyId });
	};
</script>

<Center measure="full" class="max-w-3xl py-6">
	<Stack as="section" gap="lg" class="rounded-md border bg-card p-6">
		<Inline as="header" gap="md" class="border-b pb-5">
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
				<Combobox
					id="kiosk-person-search"
					disabled={companyId == null}
					placeholder={ctx.t('kiosk.search_employee_placeholder')}
					search_placeholder={ctx.t('kiosk.search_employee_placeholder')}
					options={people.map((person) => ({
						value: person.id,
						label: person.name,
						description: person.numbers,
						icon: 'lucide:user-round'
					}))}
					value={chosen?.id ?? null}
					{...chosen === null ? {} : { display: chosen.name }}
					status={peopleQuery?.error ? 'failed' : peopleQuery?.loading ? 'loading' : 'idle'}
					on_search={(query) => (term = query)}
					on_change={choose}
				>
					{#snippet empty()}
						<p class="px-2 py-1.5 text-sm text-muted-foreground">
							{term.trim().length < 2
								? ctx.t('kiosk.search_employee_placeholder')
								: ctx.t('kiosk.no_people_match')}
						</p>
					{/snippet}
				</Combobox>
			</Stack>
			{#if companyId == null}<p class="text-sm text-muted-foreground">
					{ctx.t('kiosk.choose_entity_before_punch')}
				</p>{/if}
		</Stack>

		{#if chosen !== null}
			<Cluster gap="md" class="border-t pt-6">
				<div class="min-w-0 grow basis-48">
					<p class="truncate text-sm font-medium">{chosen.name}</p>
					<p class="pt-1 font-mono text-meta">{chosen.numbers}</p>
				</div>
				<Button
					class="h-11"
					disabled={punch.phase.status === 'running' || companyId == null}
					onclick={record}
				>
					<Icon name="lucide:clock" class="size-4" />
					{ctx.t('kiosk.record_punch')}
				</Button>
			</Cluster>
		{/if}

		<Inline as="footer" justify="end" class="border-t pt-5">
			<Button variant="ghost" class="h-11" onclick={ondone}>
				<Icon name="lucide:arrow-left" class="size-4" />
				{ctx.t('kiosk.back_to_clock')}
			</Button>
		</Inline>
	</Stack>
</Center>
