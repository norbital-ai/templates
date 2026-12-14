<script lang="ts">
	import { PlainDate, type Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Button, Editor, Section, confirm_action, download_blob } from '@norbital-ai/ui';
	import { Cluster, Stack, Grid } from '@norbital-ai/ui/layout';
	import { async_action } from '@norbital-ai/ui/effect';
	import { Effect } from 'effect';
	import type { Law } from '../jurisdiction/service/law.js';
	import { getErrorMessage } from '../../../lib/foundation.js';
	import { idOf } from '../../../lib/reads.js';
	import { canManageHr } from '../../../lib/ui/scopes/hr_viewer.js';
	import {
		type Review,
		type Extras,
		readAnnual,
		supplemented,
		included,
		yearOf,
		filingDuties,
		pay,
		withheld,
		digest,
		issues
	} from './service/annual.js';
	import { generate, portalSteps } from './service/tax_forms.js';
	import { inputBook, importInputs, schedules } from './service/annual_workbook.js';
	import { downloadWorkbook } from '../payroll_run/service/exports/xlsx_sheet.js';

	let {
		ctx,
		law,
		entity,
		due_on,
		task,
		revision,
		state: taskState,
		occurrence
	}: {
		ctx: PageContext;
		law: Law;
		entity: Id<'entity'>;
		due_on: string;
		task: Id<'obligation'>;
		revision: number;
		state: string;
		occurrence: string;
	} = $props();
	const year = $derived(yearOf(occurrence, due_on));
	const clock = ctx.clock('day');
	const duties = $derived(filingDuties(law, occurrence, due_on));
	const write = $derived(
		canManageHr(ctx) && taskState !== 'WAIVED' && occurrence.startsWith('ANNUAL:')
	);
	const versions = $derived(
		ctx.query({
			tax_filing: {
				where: {
					or: [{ entity_id: { eq: entity } }, { partner_id: { eq: entity } }],
					year: { eq: year }
				},
				limit: 1000
			}
		})
	);
	const history = $derived(
		(versions.current?.tax_filing.rows ?? []).toSorted((a, b) => b.version - a.version)
	);
	const current = $derived(history[0]);
	let source = $state.raw<Review | null>(null),
		inputs = $state.raw<Extras>({}),
		fingerprint = $state('');
	let approved = $state(false),
		verified = $state(false),
		expanded = $state(false),
		showIssues = $state(false);
	let receipt = $state<File | null>(null),
		reference = $state(''),
		filed = $state('');
	let selected = $state.raw<
		{ file: File; name: string; employee: Id<'employee_profile'>; origin: Id<'entity'> }[]
	>([]);
	const review = $derived(source ? supplemented(source, inputs) : null);
	const checks = $derived(review ? issues(review, inputs) : []);
	const people = $derived(review?.tax.people ?? []);
	const eligible = $derived(people.filter((p) => included(law.code, p)));
	const matching = $derived(current != null && fingerprint === current.fingerprint);
	const currency = $derived(textCurrency(law.code));
	function textCurrency(code: string) {
		return (
			{
				SG: 'SGD',
				MY: 'MYR',
				TH: 'THB',
				ID: 'IDR',
				PH: 'PHP',
				JP: 'JPY',
				VN: 'VND',
				CN: 'CNY',
				TW: 'TWD'
			}[code] ?? code
		);
	}
	const fmt = (v: number) =>
		v.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
	const wait = <T,>(fn: () => Promise<T>) =>
		Effect.tryPromise({ try: fn, catch: (c) => new Error(getErrorMessage(c)) });
	const choose = (accept: string, multiple = false) =>
		Effect.callback<File[]>((resume) => {
			const el = document.createElement('input');
			el.type = 'file';
			el.accept = accept;
			el.hidden = true;
			el.multiple = multiple;
			const done = () => {
				const files = Array.from(el.files ?? []);
				el.remove();
				resume(Effect.succeed(files));
			};
			el.addEventListener('change', done, { once: true });
			el.addEventListener('cancel', done, { once: true });
			document.body.append(el);
			el.click();
			return Effect.sync(() => el.remove());
		});
	const fail = (message: string) => Effect.fail(new Error(message));
	const action = async_action(
		(
			what:
				| 'preview'
				| 'report'
				| 'input'
				| 'import'
				| 'generate'
				| 'pick'
				| 'publish'
				| 'attach'
				| 'confirm'
				| 'close'
		) =>
			Effect.gen(function* () {
				if (what === 'preview') {
					const loaded = yield* readAnnual(ctx, law, entity, year);
					fingerprint = yield* wait(() => digest(supplemented(loaded, inputs), inputs));
					source = loaded;
					approved = false;
					verified = false;
					selected = [];
					return '';
				}
				const r = review;
				if (!r) return '';
				if (what === 'report' || what === 'input') {
					yield* wait(() =>
						downloadWorkbook(
							what === 'input' ? inputBook(r, inputs) : schedules(r, inputs),
							law.code +
								' ' +
								year +
								(what === 'input' ? ' additional details' : ' detailed report') +
								'.xlsx'
						)
					);
					return '';
				}
				if (!write || r.restricted || (r.secondary && what !== 'close')) return '';
				if (what === 'close') {
					const outcome = yield* ctx.act({
						'obligation.update': [{ target: { id: task, revision }, set: { state: 'FULFILLED' } }]
					});
					if (outcome.kind !== 'committed') return ctx.t('annual.held');
					return ctx.t('annual.closed');
				}
				if (what === 'import' && source) {
					const [file] = yield* choose('.xlsx');
					if (!file) return '';
					if (file.size > 5 * 1024 * 1024) return yield* fail(ctx.t('annual.error'));
					const base = source;
					const extra = yield* wait(async () => importInputs(base, await file.arrayBuffer()));
					fingerprint = yield* wait(() => digest(supplemented(base, extra), extra));
					inputs = extra;
					approved = false;
					verified = false;
					selected = [];
					return '';
				}
				if (what === 'attach') {
					receipt = (yield* choose('.pdf,.jpg,.png'))[0] ?? null;
					return '';
				}
				if (what === 'pick') {
					const files = yield* choose('.pdf', true);
					const rows: typeof selected = [];
					for (const file of files) {
						const code = file.name.replace(/\.pdf$/i, '');
						const found = eligible.filter((p) => p.number === code);
						const person = found[0];
						if (
							!person?.origin ||
							found.length !== 1 ||
							file.type !== 'application/pdf' ||
							rows.some((row) => row.employee === person.id)
						)
							return yield* fail(ctx.t('annual.unauthorised'));
						rows.push({
							file,
							name: person.name,
							employee: idOf('employee_profile', person.id),
							origin: person.origin
						});
					}
					selected = rows;
					verified = false;
					return '';
				}
				if (what === 'generate' || what === 'publish') {
					const fresh = supplemented(yield* readAnnual(ctx, law, entity, year), inputs);
					if (
						issues(fresh, inputs).length ||
						fingerprint !== (yield* wait(() => digest(fresh, inputs)))
					)
						return yield* fail(ctx.t('annual.recheck'));
				}
				if (what === 'generate' && approved && !matching) {
					const version = (current?.version ?? 0) + 1;
					const packet = yield* wait(() => generate(r, inputs, law, clock.today, version));
					const file = new File(
						[new Uint8Array(packet.bytes)],
						law.code + ' ' + year + ' v' + version + '.zip',
						{ type: 'application/zip' }
					);
					const archive = yield* ctx.upload(file, 'tax_filing.archive');
					const outcome = yield* ctx.act({
						'tax_filing.create': [
							{
								entity_id: entity,
								partner_id: r.partner ?? null,
								obligation_id: task,
								year,
								version,
								fingerprint: packet.fingerprint,
								archive
							}
						]
					});
					if (outcome.kind !== 'committed') return ctx.t('annual.held');
					download_blob(packet.bytes, { name: file.name, mime: file.type });
					approved = false;
					selected = [];
					verified = false;
					receipt = null;
					reference = '';
					return ctx.t('annual.saved');
				}
				const version = current;
				if (!version) return '';
				if (what === 'publish' && verified && selected.length && matching) {
					const batch = selected;
					if (
						!(yield* confirm_action({
							title: ctx.t('annual.distribute') + ' · ' + batch.length,
							body: ctx.t('annual.confirmIssue'),
							confirm_label: ctx.t('annual.distribute')
						}))
					)
						return '';
					const rows = yield* Effect.forEach(
						batch,
						(entry) =>
							ctx.upload(entry.file, 'tax_certificate.certificate').pipe(
								Effect.map((certificate) => ({
									filing_id: version.id,
									entity_id: entry.origin,
									employee_id: entry.employee,
									year,
									version: version.version,
									certificate
								}))
							),
						{ concurrency: 3 }
					);
					const outcome = yield* ctx.act({ 'tax_certificate.create': rows });
					if (outcome.kind !== 'committed') return ctx.t('annual.held');
					selected = [];
					verified = false;
					return ctx.t('annual.issued');
				}
				if (what === 'confirm' && receipt && reference.trim() && filed && !version.filed_on) {
					if (
						!(yield* confirm_action({
							title: ctx.t('annual.confirm'),
							body: ctx.t('annual.complete'),
							confirm_label: ctx.t('annual.confirm')
						}))
					)
						return '';
					const proof = yield* ctx.upload(receipt, 'tax_filing.receipt');
					const outcome = yield* ctx.act({
						'tax_filing.update': [
							{
								target: { id: version.id, revision: version.revision },
								set: {
									receipt: proof,
									reference: reference.trim(),
									filed_on: PlainDate.unsafe(filed)
								}
							}
						]
					});
					if (outcome.kind !== 'committed') return ctx.t('annual.held');
					receipt = null;
					reference = '';
					return ctx.t('annual.recorded');
				}
				return '';
			}).pipe(Effect.mapError(getErrorMessage))
	);
	const running = $derived(action.phase.status === 'running');
</script>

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
					<Button
						variant={review ? 'outline' : 'default'}
						disabled={running}
						onclick={() => action.run('preview')}
					>
						{ctx.t(review ? 'annual.refresh' : 'annual.preview')}
					</Button>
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
		{#if review}
			{@const r = review}
			{#if r.partner}<p class="text-sm font-medium">
					{ctx.t('annual.scope')} · {r.tax.company.name}
				</p>{/if}
			<Grid minimum="compact">
				{#each [[ctx.t('annual.people'), eligible.length + ' / ' + people.length], [ctx.t('annual.slips'), r.tax.slips], [ctx.t('annual.pay'), currency + ' ' + fmt(eligible.reduce((s, p) => s + pay(law.code, p), 0))], [ctx.t('annual.tax'), currency + ' ' + fmt(eligible.reduce((s, p) => s + withheld(law.code, p), 0))]] as stat}
					<div class="min-w-0">
						<div class="text-xs text-muted-foreground">{stat[0]}</div>
						<div class="break-words font-medium tabular-nums">{stat[1]}</div>
					</div>
				{/each}
			</Grid>
			{#if r.restricted || r.secondary}
				<p class="text-sm text-muted-foreground">{ctx.t('annual.restricted')}</p>
				{#if r.secondary && write && current?.filed_on && taskState === 'OPEN'}<Button
						variant="outline"
						disabled={running}
						onclick={() => action.run('close')}
					>
						{ctx.t('annual.close')}
					</Button>{/if}
			{:else}
				<div class="rounded-lg border border-border p-3">
					<Stack gap="xs">
						<p class="text-sm font-medium" class:text-destructive={checks.length > 0}>
							{checks.length
								? ctx.t('annual.issues') + ' · ' + checks.length
								: ctx.t('annual.ready')}
						</p>
						{#each checks.slice(0, showIssues ? checks.length : 3) as problem}<p class="text-sm">
								{problem}
							</p>{/each}
						{#if checks.length > 3}<Button
								variant="link"
								onclick={() => (showIssues = !showIssues)}
							>
								{ctx.t(showIssues ? 'annual.less' : 'annual.more')}
							</Button>{/if}
					</Stack>
				</div>
			{/if}
			<p class="text-sm text-muted-foreground">{ctx.t('annual.review')}</p>
			<Cluster gap="xs">
				<Button variant="outline" disabled={running} onclick={() => action.run('report')}>
					{ctx.t('annual.details')}
				</Button>
				{#if write && !r.secondary && !r.restricted}
					<Button variant="outline" disabled={running} onclick={() => action.run('input')}>
						{ctx.t('annual.template')}
					</Button>
					<Button variant="outline" disabled={running} onclick={() => action.run('import')}>
						{ctx.t('annual.import')}
					</Button>
				{/if}
			</Cluster>
			{#if people.length}
				<div class="divide-y divide-border text-sm">
					{#each people.slice(0, expanded ? people.length : 5) as person (person.id)}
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
				{#if people.length > 5}<Button variant="link" onclick={() => (expanded = !expanded)}>
						{ctx.t(expanded ? 'annual.less' : 'annual.more')}
					</Button>{/if}
			{/if}
			{#if !r.secondary && !r.restricted}
				<Section title={ctx.t('annual.employer')} name="annual_generate" icon="lucide:building-2">
					<Stack gap="sm">
						<p class="text-sm text-muted-foreground">{portalSteps[law.code]}</p>
						{#if current}<p class="text-sm font-medium">
								{ctx.t(matching ? 'annual.unchanged' : 'annual.changed')}
							</p>{/if}
						{#if write && !matching}
							<label class="flex items-start gap-2 text-sm">
								<input
									type="checkbox"
									bind:checked={approved}
									disabled={running || !!checks.length}
								/>{ctx.t('annual.ack')}
							</label>
							<Button
								disabled={!approved ||
									running ||
									checks.length > 0 ||
									versions.loading ||
									!!versions.error}
								onclick={() => action.run('generate')}
							>
								{ctx.t(current ? 'annual.amend' : 'annual.generate')}
							</Button>
						{/if}
					</Stack>
				</Section>
				{#if current && write}
					{#if matching}
						<Section name="annual_send" title={ctx.t('annual.employee')} icon="lucide:lock-keyhole">
							<Stack gap="sm">
								<p class="text-sm text-muted-foreground">{ctx.t('annual.hint')}</p>
								<Button variant="outline" disabled={running} onclick={() => action.run('pick')}>
									{ctx.t('annual.upload')}
								</Button>
								{#if selected.length}
									{#each selected as s (s.employee)}<p class="text-sm">
											{s.file.name} → {s.name}
										</p>{/each}
									<label class="flex gap-2 text-sm">
										<input type="checkbox" disabled={running} bind:checked={verified} />{ctx.t(
											'annual.approve'
										)}
									</label>
									<Button disabled={running || !verified} onclick={() => action.run('publish')}>
										{ctx.t('annual.distribute')} · {selected.length}
									</Button>
								{/if}
							</Stack>
						</Section>
					{/if}
					{#if current.filed_on && taskState === 'OPEN'}
						<Button disabled={running} onclick={() => action.run('close')}>
							{ctx.t('annual.close')}
						</Button>
					{:else if !current.filed_on}
						<Section title={ctx.t('annual.receipt')} name="annual_receipt" icon="lucide:receipt">
							<Stack gap="sm">
								<Grid minimum="compact">
									<div>
										<p class="text-xs text-muted-foreground">{ctx.t('annual.number')}</p>
										<Editor
											{ctx}
											name="reference"
											kind={{ kind: 'text' }}
											value={reference}
											on_change={(v) => (reference = String(v ?? ''))}
										/>
									</div>
									<div>
										<p class="text-xs text-muted-foreground">{ctx.t('annual.date')}</p>
										<Editor
											{ctx}
											name="filed_on"
											kind={{ kind: 'date' }}
											value={filed || null}
											on_change={(v) => (filed = String(v ?? ''))}
										/>
									</div>
								</Grid>
								<Cluster gap="sm">
									<Button variant="outline" disabled={running} onclick={() => action.run('attach')}>
										{receipt?.name ?? ctx.t('annual.add')}
									</Button>
									<Button
										disabled={running ||
											!receipt ||
											!reference.trim() ||
											!filed ||
											filed > clock.today}
										onclick={() => action.run('confirm')}
									>
										{ctx.t('annual.confirm')}
									</Button>
								</Cluster>
							</Stack>
						</Section>
					{/if}
				{/if}
			{/if}
		{/if}

		{#if history.length}
			<Section name="annual_versions" title={ctx.t('annual.history')} icon="lucide:history">
				{#each history as item (item.id)}
					<div class="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
						<span>
							{ctx.t('annual.version')}
							{item.version} · {item.filed_on ?? ctx.t('annual.unfiled')}
							{item.reference ?? ''}
						</span>
						<Cluster gap="sm">
							<a
								class="font-medium underline underline-offset-4"
								href={ctx.file_url(item.archive)}
								download
							>
								{ctx.t('annual.download')}
							</a>
							{#if item.receipt}<a
									class="font-medium underline underline-offset-4"
									href={ctx.file_url(item.receipt)}
									download
								>
									{ctx.t('annual.onfile')}
								</a>{/if}
						</Cluster>
					</div>
				{/each}
			</Section>
		{/if}
		{#if running}<p role="status" class="text-sm">{ctx.t('annual.pending')}</p>
		{:else if action.phase.status === 'failed'}<p role="alert" class="text-sm text-destructive">
				{action.phase.error}
			</p>
		{:else if action.phase.status === 'succeeded' && action.phase.value}<p
				role="status"
				class="text-sm font-medium"
			>
				{action.phase.value}
			</p>{/if}
	</Stack>
</Section>
