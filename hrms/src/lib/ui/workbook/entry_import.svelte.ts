import { PlainDate, type ActInput, type Callable, type Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { notify_outcome, toast } from '@norbital-ai/ui';
import { Effect } from 'effect';
import type {
	EntryEmployee,
	EntryEntity,
	EntryLaws
} from '../../../data/model/entry/service/entry_workbook.js';
import type { pageLaws } from '../law.svelte.js';
import type { CompanyScope } from '../scopes/company_scope.svelte.js';
import {
	only,
	runWorkbookImportSteps,
	workbookImportError,
	WorkbookImportError,
	type WorkbookGrids
} from './workbook_import.js';

/** What every entry sheet parser reads of the picked company: itself, its employments and the laws by date. */
export type EntryParty = {
	readonly entity: EntryEntity;
	readonly employees: readonly EntryEmployee[];
	readonly laws: EntryLaws;
};
/** A read's answer by model: each root says whether rows were left out (`next`). */
type Answer = Readonly<Record<string, { readonly next: unknown }>>;
type Held = Answer & {
	readonly employment: {
		readonly rows: readonly {
			readonly id: EntryEmployee['id'];
			readonly employee_number: string;
			readonly entity_id: EntryEmployee['entity_id'];
			readonly effective_range: { readonly from: string; readonly to: string | null };
		}[];
	};
};

/** The stints a parsed sheet names and the days it spans: the only place its rows could repeat rows already held. */
export type EntryWindow = {
	readonly stints: readonly Id<'employment'>[];
	readonly from: PlainDate;
	readonly to: PlainDate;
};
/** The window of parsed rows, from the first day any of them names to the last; null when there are none. */
export const windowOf = (
	rows: readonly { readonly employment_id: Id<'employment'>; readonly days: readonly string[] }[]
): EntryWindow | null => {
	const days = rows.flatMap((row) => row.days.map((day) => day.slice(0, 10))).toSorted();
	const from = days[0];
	const to = days.at(-1);
	return from === undefined || to === undefined
		? null
		: {
				stints: [...new Set(rows.map((row) => row.employment_id))],
				from: PlainDate.unsafe(from),
				to: PlainDate.unsafe(to)
			};
};
/** A read that left rows out cannot tell what a file repeats: the import is refused, never checked against part. */
const complete = (t: PageContext['t'], answer: Answer) => {
	const cut = Object.keys(answer).filter((model) => answer[model]?.next != null);
	return cut.length === 0
		? Effect.void
		: Effect.fail(
				new WorkbookImportError({
					message: t('component.workbook_records_cut', { models: cut.join(', ') }),
					detail: []
				})
			);
};

/** A sheet's number as the plain decimal a write takes. */
export const plain = (amount: number) =>
	new Intl.NumberFormat('en', { useGrouping: false, maximumFractionDigits: 20 }).format(amount);

/** Standard company-scoped employment query shared by every entry workbook import. */
export const employmentQuery = (companyId: Id<'entity'>) =>
	({
		where: { entity_id: { eq: companyId } },
		fields: ['employee_number', 'entity_id', 'effective_range'],
		limit: 10000
	}) as const;

/**
 * One entry sheet's import for the picked company, read only when the user picks a workbook: what the sheet parses
 * against (`load`: the company's stints, and anything else its rows name), then the rows already held in the window
 * the parsed sheet spans (`held`), so its repeats are left out; one create act writes the rest. The toolbar action
 * returns the import's Effect, so the toolbar holds its progress.
 */
export function entryImport<const A extends string, H extends Held, X extends Answer, E>(
	ctx: Pick<PageContext, 't' | 'act'>,
	scope: CompanyScope,
	laws: ReturnType<typeof pageLaws>,
	options: {
		readonly action: A extends Callable ? A : Callable;
		readonly label: () => string;
		readonly load: (companyId: Id<'entity'>) => Effect.Effect<H, E>;
		readonly held: (window: EntryWindow) => Effect.Effect<X, E>;
		/** `held` is null on the first parse, which finds the sheet's window. */
		build(
			grids: WorkbookGrids,
			party: EntryParty,
			held: X | null,
			current: H
		): {
			readonly rows: ActInput<A>;
			readonly warnings: readonly string[];
			readonly window: EntryWindow | null;
		};
	}
) {
	const buildPayload = (grids: WorkbookGrids) =>
		Effect.gen(function* () {
			const company = scope.company;
			if (company == null)
				return yield* Effect.fail(workbookImportError(ctx.t('component.loading')));
			const current = yield* options.load(company.id).pipe(Effect.mapError(workbookImportError));
			yield* complete(ctx.t, current);
			const party: EntryParty = {
				entity: {
					id: company.id,
					code: company.code ?? null,
					name: company.name,
					settings_code: company.settings_code
				},
				employees: current.employment.rows.map((row) => ({
					id: row.id,
					number: row.employee_number,
					entity_id: row.entity_id,
					from: row.effective_range.from,
					to: row.effective_range.to
				})),
				laws: laws.on
			};
			const parse = (held: X | null) =>
				Effect.try({
					try: () => options.build(grids, party, held, current),
					catch: workbookImportError
				});
			const first = yield* parse(null);
			if (first.window === null) return first;
			const held = yield* options.held(first.window).pipe(Effect.mapError(workbookImportError));
			yield* complete(ctx.t, held);
			return yield* parse(held);
		});
	const run = () =>
		runWorkbookImportSteps(ctx, {
			recordLabel: options.label().toLowerCase(),
			buildPayload,
			submit: ({ rows, warnings }) =>
				ctx.act(only(options.action, rows)).pipe(
					Effect.map((outcome) => {
						if (outcome.kind === 'pending_approval') {
							toast.info(ctx.t('offboarding.pending'));
							return { skipped: true } as const;
						}
						if (outcome.kind === 'running') {
							notify_outcome(ctx, outcome);
							return { skipped: true } as const;
						}
						const written: unknown = rows;
						return { imported: Array.isArray(written) ? written.length : 0, warnings };
					})
				)
		});
	return (name: string) => ({
		run,
		icon: 'lucide:file-spreadsheet',
		name,
		disabled: () => (scope.company == null || laws.loading ? ctx.t('component.loading') : null)
	});
}
