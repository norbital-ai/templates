<script lang="ts">
	import { PlainDate, type Id, type Row } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		Checkbox,
		Editor,
		FieldControl,
		Icon,
		Section,
		confirm_action,
		download_blob
	} from '@norbital-ai/ui';
	import { Cluster, Stack, Grid } from '@norbital-ai/ui/layout';
	import { async_action } from '@norbital-ai/ui/effect';
	import { Effect } from 'effect';
	import type { Law } from '../../../service/law_fold/+service.js';
	import { getErrorMessage } from '../../../service/foundation/+service.js';
	import { idOf } from '../../../service/reads/io.js';
	import { chooseFiles } from '../../../lib/ui/workbook/workbook_import.js';
	import {
		type Sheet,
		figuresOf,
		included,
		filingDuties,
		laidOut,
		pay,
		filingsOf,
		withheld,
		yearOf
	} from './service/annual.js';
	import { generate, portalSteps } from './service/tax_forms.js';
	import { inputBook, importInputs, schedules } from './service/annual_workbook.js';
	import { downloadWorkbook } from '../payroll_run/service/exports/xlsx_sheet.js';

	let {
		ctx,
		law,
		entity,
		task,
		revision,
		state: taskState,
		occurrence,
		figures,
		details
	}: {
		ctx: PageContext<'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager'>;
		law: Law;
		entity: Id<'entity'>;
		task: Id<'obligation'>;
		revision: number;
		state: string;
		occurrence: string;
		/** The year as `tax_figures` worked it out and stored it on the task. This page lays it out and works nothing out. */
		figures: Row<'obligation'>['tax_figures'];
		/** What HR gave that payroll does not hold, as the task stores it. */
		details: Row<'obligation'>['tax_inputs'];
	} = $props();
	type WriteCtx = PageContext<'entity_hr_controller' | 'hr_controller' | 'hr_manager'>;
	const year = $derived(yearOf({ occurrence_key: occurrence }));
	const clock = ctx.clock('day');
	const duties = $derived(filingDuties(law, occurrence));
	const writeCtx = $derived(
		taskState === 'WAIVED' ? null : ctx.for('entity_hr_controller', 'hr_controller', 'hr_manager')
	);
	const versions = $derived(
		ctx.query.tax_filing({
			name: 'default',
			where: {
				or: [{ entity_id: { eq: entity } }, { partner_id: { eq: entity } }],
				year: { eq: year }
			},
			// fuselage-check:allow page-read-limit -- one company's filings of one year, every version listed
			limit: 1000
		})
	);
	const history = $derived(
		(versions.current?.rows ?? []).toSorted((a, b) => b.version - a.version)
	);
	const current = $derived(history[0]);
	type Filed = NonNullable<typeof current>;
	// the company this one files for as well keeps its year on its own task: only who may read both sees it here
	const own = $derived(figuresOf(figures));
	const partner = $derived(own?.filing.kind === 'main' ? own.filing.partner : null);
	const beside = $derived(
		partner === null
			? null
			: ctx.query.obligation({
					name: 'row',
					where: { ...filingsOf(year), entity_id: { eq: partner } },
					order_by: { occurrence_key: 'asc' },
					limit: 1
				})
	);
	const theirs = $derived(beside?.current?.rows[0] ?? null);
	const sheet = $derived(own === null ? null : laidOut(own, details ?? {}, theirs));
	const people = $derived(sheet?.review.tax.people ?? []);
	const eligible = $derived(people.filter((p) => included(law.code, p)));
	const matching = $derived(current != null && own?.fingerprint === current.fingerprint);
	const currency = $derived(String(law.settings.currency));
	const fmt = (v: number) =>
		v.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

	type Picked = {
		readonly file: File;
		readonly name: string;
		readonly employee: Id<'employee_profile'>;
		readonly origin: Id<'entity'>;
	};
	/** What HR is in the middle of. `of` is the fingerprint it began on: when the stored figures change, it is over. */
	type Step =
		| { readonly kind: 'reviewing' }
		| { readonly kind: 'approved'; readonly of: string }
		| {
				readonly kind: 'issuing';
				readonly of: string;
				readonly picked: readonly Picked[];
				readonly verified: boolean;
		  }
		| {
				readonly kind: 'filing';
				readonly receipt: File | null;
				readonly reference: string;
				readonly filed: string;
		  };
	type Receipt = Extract<Step, { kind: 'filing' }>;
	let held = $state.raw<Step>({ kind: 'reviewing' });
	const step = $derived<Step>(
		'of' in held && held.of !== own?.fingerprint ? { kind: 'reviewing' } : held
	);
	const receipt = $derived<Receipt>(
		step.kind === 'filing' ? step : { kind: 'filing', receipt: null, reference: '', filed: '' }
	);
	let shown = $state<'short' | 'problems' | 'people'>('short');

	const wait = <T,>(fn: () => Promise<T>) =>
		Effect.tryPromise({ try: fn, catch: (c) => new Error(getErrorMessage(c)) });
	const fail = (message: string) => Effect.fail(new Error(message));
	// each step is its own function below; one runs at a time, and the last line of the section says how it went
	const doing = async_action((work: () => Effect.Effect<string, unknown>) =>
		Effect.suspend(work).pipe(Effect.mapError(getErrorMessage))
	);
	const running = $derived(doing.phase.status === 'running');
	// the server works the year out again, and the stored year follows: this page only asks
	const again = (w: WriteCtx) => w.run('tax_figures', { task }).pipe(Effect.as(''));

	const book = (s: Sheet, kind: 'report' | 'details') =>
		wait(() =>
			downloadWorkbook(
				kind === 'details' ? inputBook(s.review, s.details) : schedules(s.review, s.details),
				`${law.code} ${year} ${kind === 'details' ? 'additional details' : 'detailed report'}.xlsx`
			)
		).pipe(Effect.as(''));
	const keep = (w: WriteCtx, s: Sheet) =>
		Effect.gen(function* () {
			const [file] = yield* chooseFiles('.xlsx');
			if (!file) return '';
			const given = yield* wait(async () => importInputs(s.review, await file.arrayBuffer()));
			// each company keeps its own people's answers on its own task; the one that files keeps the employer's
			const from = (company: Id<'entity'>) =>
				Object.fromEntries(
					s.review.tax.people.flatMap((p) => {
						const answers = given[p.id];
						return p.origin !== company || answers === undefined ? [] : [[p.id, answers]];
					})
				);
			const outcome = yield* w.update.obligation([
				{
					target: { id: task, revision },
					set: {
						tax_inputs: {
							...from(entity),
							...(given.company === undefined ? {} : { company: given.company })
						}
					}
				},
				...(theirs === null || partner === null
					? []
					: [
							{
								target: { id: theirs.id, revision: theirs.revision },
								set: { tax_inputs: from(partner) }
							}
						])
			]);
			return outcome.kind === 'committed' ? '' : ctx.t('offboarding.pending');
		});
	const archive = (w: WriteCtx, s: Sheet, print: string) =>
		Effect.gen(function* () {
			// the package is made from the figures HR approved: worked out again meanwhile, they are reviewed again
			if (own?.fingerprint !== print) return yield* fail(ctx.t('annual.recheck'));
			const version = (current?.version ?? 0) + 1;
			const bytes = yield* wait(() => generate(s.review, s.details, print, clock.today, version));
			const file = new File([new Uint8Array(bytes)], `${law.code} ${year} v${version}.zip`, {
				type: 'application/zip'
			});
			const kept = yield* w.upload(file, 'tax_filing.archive');
			const outcome = yield* w.create.tax_filing([
				{
					entity_id: entity,
					partner_id: partner,
					obligation_id: task,
					year,
					version,
					fingerprint: print,
					archive: kept
				}
			]);
			if (outcome.kind !== 'committed') return ctx.t('offboarding.pending');
			download_blob(bytes, { name: file.name, mime: file.type });
			held = { kind: 'reviewing' };
			return ctx.t('annual.saved');
		});
	const pick = (print: string) =>
		Effect.gen(function* () {
			const picked: Picked[] = [];
			for (const file of yield* chooseFiles('.pdf', true)) {
				const code = file.name.replace(/\.pdf$/i, '');
				const found = eligible.filter((p) => p.number === code);
				const person = found[0];
				if (
					!person?.origin ||
					found.length !== 1 ||
					file.type !== 'application/pdf' ||
					picked.some((row) => row.employee === person.id)
				)
					return yield* fail(ctx.t('annual.unauthorised'));
				picked.push({
					file,
					name: person.name,
					employee: idOf('employee_profile', person.id),
					origin: person.origin
				});
			}
			held = { kind: 'issuing', of: print, picked, verified: false };
			return '';
		});
	const issue = (w: WriteCtx, version: Filed, picked: readonly Picked[]) =>
		Effect.gen(function* () {
			if (
				!(yield* confirm_action({
					title: ctx.t('annual.distribute') + ' · ' + picked.length,
					body: ctx.t('annual.confirmIssue'),
					confirm_label: ctx.t('annual.distribute')
				}))
			)
				return '';
			const rows = yield* Effect.forEach(
				picked,
				(entry) =>
					w.upload(entry.file, 'tax_certificate.certificate').pipe(
						Effect.map((certificate) => ({
							filing_id: version.id,
							entity_id: entry.origin,
							employee_id: entry.employee,
							certificate
						}))
					),
				{ concurrency: 3 }
			);
			const outcome = yield* w.create.tax_certificate(rows);
			if (outcome.kind !== 'committed') return ctx.t('offboarding.pending');
			held = { kind: 'reviewing' };
			return ctx.t('annual.issued');
		});
	const attach = (entry: Receipt) =>
		chooseFiles('.pdf,.jpg,.png').pipe(
			Effect.map(([file]) => {
				held = { ...entry, receipt: file ?? null };
				return '';
			})
		);
	const record = (w: WriteCtx, version: Filed, entry: Receipt) =>
		Effect.gen(function* () {
			if (entry.receipt === null) return '';
			if (
				!(yield* confirm_action({
					title: ctx.t('annual.confirm'),
					body: ctx.t('annual.complete'),
					confirm_label: ctx.t('annual.confirm')
				}))
			)
				return '';
			const proof = yield* w.upload(entry.receipt, 'tax_filing.receipt');
			const outcome = yield* w.update.tax_filing([
				{
					target: { id: version.id, revision: version.revision },
					set: {
						receipt: proof,
						reference: entry.reference.trim(),
						filed_on: PlainDate.unsafe(entry.filed)
					}
				}
			]);
			if (outcome.kind !== 'committed') return ctx.t('offboarding.pending');
			held = { kind: 'reviewing' };
			return ctx.t('annual.recorded');
		});
</script>

{#snippet act(
	label: string,
	work: () => Effect.Effect<string, unknown>,
	variant: 'default' | 'outline' = 'outline',
	off = false
)}
	<Button {variant} disabled={running || off} onclick={() => doing.run(work)}>{label}</Button>
{/snippet}

<Section name="tax_form" title={ctx.t('annual.title')} icon="lucide:files">
	<Stack gap="md">
		<div class="rounded-lg border border-border bg-muted/30 p-4">
			<Stack gap="sm">
				<Cluster gap="sm" align="center" justify="between">
					<div>
						<p class="text-xs font-medium text-muted-foreground">
							{ctx.t('annual.year')} · {law.code}
						</p>
						<p class="text-metric font-medium tabular-nums">{year}</p>
					</div>
					{#if writeCtx !== null}
						{@const w = writeCtx}
						{@render act(
							ctx.t(sheet ? 'annual.refresh' : 'annual.preview'),
							() => again(w),
							sheet ? 'outline' : 'default'
						)}
					{/if}
				</Cluster>
				{#each duties as d (d.code)}
					<div
						class="flex items-baseline justify-between gap-2 border-t border-border pt-2 text-sm"
					>
						<span class="font-medium">{d.form}</span><span
							class="shrink-0 tabular-nums text-muted-foreground"
						>
							{d.due}
						</span>
					</div>
				{/each}
			</Stack>
		</div>
		{#if versions.error}<p role="alert" class="text-sm text-destructive">
				{versions.error.message}
			</p>{/if}
		{#if sheet && own}
			{@const s = sheet}
			{@const tax = s.review.tax}
			{@const print = own.fingerprint}
			{#if partner !== null && s.by === 'here'}<p class="text-sm font-medium">
					{ctx.t('annual.scope')} · {tax.company.name}
				</p>{/if}
			<Grid as="dl" minimum="compact" data-metrics>
				{#each [[ctx.t('annual.people'), eligible.length + ' / ' + people.length], [ctx.t('annual.slips'), tax.slips], [ctx.t('annual.pay'), currency + ' ' + fmt(eligible.reduce((sum, p) => sum + pay(law.code, p), 0))], [ctx.t('annual.tax'), currency + ' ' + fmt(eligible.reduce((sum, p) => sum + withheld(law.code, p), 0))]] as stat}
					<div class="min-w-0">
						<dt class="text-xs text-muted-foreground">{stat[0]}</dt>
						<dd class="break-words font-medium tabular-nums">{stat[1]}</dd>
					</div>
				{/each}
			</Grid>
			{#if s.by !== 'here'}
				<p class="text-sm text-muted-foreground">{ctx.t('annual.restricted')}</p>
			{:else}
				<div class="rounded-lg border border-border p-3">
					<Stack gap="xs">
						<p class="text-sm font-medium" class:text-destructive={s.problems.length > 0}>
							{s.problems.length
								? ctx.t('annual.issues') + ' · ' + s.problems.length
								: ctx.t('annual.ready')}
						</p>
						{#each s.problems.slice(0, shown === 'problems' ? s.problems.length : 3) as problem}<p
								class="text-sm"
							>
								{problem}
							</p>{/each}
						{#if s.problems.length > 3}<Button
								variant="link"
								onclick={() => (shown = shown === 'problems' ? 'short' : 'problems')}
							>
								{ctx.t(shown === 'problems' ? 'annual.less' : 'annual.more')}
							</Button>{/if}
					</Stack>
				</div>
			{/if}
			<p class="text-sm text-muted-foreground">{ctx.t('annual.review')}</p>
			<Cluster gap="xs">
				{@render act(ctx.t('annual.details'), () => book(s, 'report'))}
				{#if writeCtx !== null && s.by === 'here'}
					{@const w = writeCtx}
					{@render act(ctx.t('annual.template'), () => book(s, 'details'))}
					{@render act(ctx.t('annual.import'), () => keep(w, s))}
				{/if}
			</Cluster>
			{#if people.length}
				<div class="divide-y divide-border text-sm">
					{#each people.slice(0, shown === 'people' ? people.length : 5) as person (person.id)}
						<div class="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
							<span class="break-words">
								{person.name} <span class="text-xs text-muted-foreground">{person.number}</span>
							</span>
							<span class="tabular-nums">
								{included(law.code, person) ? fmt(pay(law.code, person)) : ctx.t('annual.skip')}
							</span>
						</div>
					{/each}
				</div>
				{#if people.length > 5}<Button
						variant="link"
						onclick={() => (shown = shown === 'people' ? 'short' : 'people')}
					>
						{ctx.t(shown === 'people' ? 'annual.less' : 'annual.more')}
					</Button>{/if}
			{/if}
			{#if s.by === 'here'}
				<Section title={ctx.t('annual.employer')} name="annual_generate" icon="lucide:building-2">
					<Stack gap="sm">
						<p class="text-sm text-muted-foreground">{portalSteps[law.code]}</p>
						{#if current}<p class="text-sm font-medium">
								{ctx.t(matching ? 'annual.unchanged' : 'annual.changed')}
							</p>{/if}
						{#if writeCtx !== null && !matching}
							{@const w = writeCtx}
							{@const unfit = s.problems.length > 0 || versions.loading || !!versions.error}
							<label class="flex min-h-11 cursor-pointer items-start gap-2.5 py-2 text-sm">
								<Checkbox
									class="relative top-0.5 shrink-0"
									checked={step.kind === 'approved'}
									disabled={running || unfit}
									on_checked_change={(on) =>
										(held = on ? { kind: 'approved', of: print } : { kind: 'reviewing' })}
								/>
								<span>{ctx.t('annual.ack')}</span>
							</label>
							{@render act(
								ctx.t(current ? 'annual.amend' : 'annual.generate'),
								() => archive(w, s, print),
								'default',
								step.kind !== 'approved' || unfit
							)}
						{/if}
					</Stack>
				</Section>
				{#if current && writeCtx !== null}
					{@const w = writeCtx}
					{@const version = current}
					{#if matching}
						<Section name="annual_send" title={ctx.t('annual.employee')} icon="lucide:lock-keyhole">
							<Stack gap="sm">
								<p class="text-sm text-muted-foreground">{ctx.t('annual.hint')}</p>
								{@render act(ctx.t('annual.upload'), () => pick(print))}
								{#if step.kind === 'issuing' && step.picked.length}
									{@const batch = step}
									{#each batch.picked as one (one.employee)}<p class="text-sm">
											{one.file.name} → {one.name}
										</p>{/each}
									<label class="flex min-h-11 cursor-pointer items-start gap-2.5 py-2 text-sm">
										<Checkbox
											class="relative top-0.5 shrink-0"
											disabled={running}
											checked={batch.verified}
											on_checked_change={(verified) => (held = { ...batch, verified })}
										/>
										<span>{ctx.t('annual.approve')}</span>
									</label>
									{@render act(
										ctx.t('annual.distribute') + ' · ' + batch.picked.length,
										() => issue(w, version, batch.picked),
										'default',
										!batch.verified
									)}
								{/if}
							</Stack>
						</Section>
					{/if}
					{#if !version.filed_on}
						<Section title={ctx.t('annual.receipt')} name="annual_receipt" icon="lucide:receipt">
							<Stack gap="sm">
								<Grid minimum="compact">
									<FieldControl id="annual-receipt-reference" label={ctx.t('annual.number')}>
										<Editor
											{ctx}
											id="annual-receipt-reference"
											name="reference"
											kind={{ kind: 'text' }}
											value={receipt.reference}
											on_change={(v) => (held = { ...receipt, reference: String(v ?? '') })}
										/>
									</FieldControl>
									<FieldControl id="annual-receipt-date" label={ctx.t('annual.date')}>
										<Editor
											{ctx}
											id="annual-receipt-date"
											name="filed_on"
											kind={{ kind: 'date' }}
											value={receipt.filed || null}
											on_change={(v) => (held = { ...receipt, filed: String(v ?? '') })}
										/>
									</FieldControl>
								</Grid>
								<Cluster gap="sm">
									{@render act(receipt.receipt?.name ?? ctx.t('annual.add'), () => attach(receipt))}
									{@render act(
										ctx.t('annual.confirm'),
										() => record(w, version, receipt),
										'default',
										receipt.receipt === null ||
											!receipt.reference.trim() ||
											!receipt.filed ||
											receipt.filed > clock.today
									)}
								</Cluster>
							</Stack>
						</Section>
					{/if}
				{/if}
			{/if}
		{/if}

		{#if history.length}
			<Section name="annual_versions" title={ctx.t('annual.history')} icon="lucide:history">
				<Stack gap="xs">
					{#each history as item (item.id)}
						<div class="flex flex-col gap-2 rounded-md border border-border p-3 text-sm">
							<span class="font-medium tabular-nums">
								{ctx.t('annual.version')}
								{item.version} · {item.filed_on ?? ctx.t('annual.unfiled')}
								{item.reference ?? ''}
							</span>
							<Stack gap="xs">
								<a
									class="flex min-h-11 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent active:bg-muted"
									href={ctx.file_url(item.archive)}
									download
								>
									<span>{ctx.t('annual.download')}</span>
									<Icon name="lucide:download" class="size-4 shrink-0 text-muted-foreground" />
								</a>
								{#if item.receipt}
									<a
										class="flex min-h-11 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent active:bg-muted"
										href={ctx.file_url(item.receipt)}
										download
									>
										<span>{ctx.t('annual.onfile')}</span>
										<Icon name="lucide:file-text" class="size-4 shrink-0 text-muted-foreground" />
									</a>
								{/if}
							</Stack>
						</div>
					{/each}
				</Stack>
			</Section>
		{/if}
		{#if doing.phase.status === 'running'}<p role="status" class="text-sm">
				{ctx.t('annual.pending')}
			</p>
		{:else if doing.phase.status === 'failed'}<p role="alert" class="text-sm text-destructive">
				{doing.phase.error}
			</p>
		{:else if doing.phase.status === 'succeeded' && doing.phase.value}<p
				role="status"
				class="text-sm font-medium"
			>
				{doing.phase.value}
			</p>{/if}
	</Stack>
</Section>
