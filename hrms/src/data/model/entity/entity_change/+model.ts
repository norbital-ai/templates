import { model, type EffectCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { refusing } from '../../payroll_run/service/refusals.js';
import { COMPANY_FIELDS, companyChange, companyOn, employerOn } from '../service/company.js';
import { firstTouched } from '../../../../service/dated/+service.js';
import {
	addDays,
	isJsonObject,
	jsonObject,
	type JsonObject
} from '../../../../service/foundation/+service.js';
import { idsOf, queryRows, type Reader } from '../../../../service/reads/io.js';
import { declaredWrite } from '../../jurisdiction/service/configuration.js';
import {
	applyRegisteredEffects,
	validateRegistered
} from '../../jurisdiction/service/registrations.js';

type Verb = 'create' | 'update' | 'delete';
/** A callback's change: a create has no row before it, a delete none after. */
type Change = { readonly before: object | null; readonly after: object | null };

/**
 * The companies a write touches, in one read: every change of theirs as it stands with the write (`now`) and as it stood
 * without it (`was`). A write reads its own rows as its act leaves them (`as_of: 'write'`).
 */
const companies = Effect.fnUntraced(function* (
	read: Pick<Reader, 'entity' | 'entity_change'>,
	written: readonly Change[],
	act: { readonly as_of?: 'write' } = {}
) {
	const row = (value: object | null) => (value === null ? undefined : jsonObject(value));
	const changes = written.map(({ before, after }) => ({ before: row(before), after: row(after) }));
	const rows = changes.map(({ before, after }) => before ?? after);
	const ids = idsOf(
		'entity',
		rows.map((change) => change?.entity_id)
	);
	const { entity, entity_change: now } = yield* queryRows({
		entity: read.entity({
			name: 'row',
			where: { id: { in: ids } },
			omit: [
				'code',
				'confidential',
				'true_as_of',
				'late_notice_minutes',
				'late_notice_policies',
				'created_at',
				'created_by',
				'updated_at',
				'updated_by'
			],
			limit: 10000
		}),
		entity_change: read.entity_change({
			name: 'row',
			where: { entity_id: { in: ids } },
			limit: 10000,
			...act
		})
	});
	const own = new Set(rows.map((change) => change?.id));
	const others = now.filter((change) => !own.has(change.id));
	return { entity, changes, now, was: [...others, ...changes.map(({ before }) => before)] };
});

const of = (entity: JsonObject, rows: readonly (JsonObject | undefined)[]) =>
	rows.flatMap((row) => (row !== undefined && row.entity_id === entity.id ? [row] : []));

/**
 * The company as a registered rule or effect reads it at a change: its plain fields with its dated values on that day,
 * from that day to the day before its next change.
 */
const entryOn = (entity: JsonObject, changes: readonly JsonObject[], day: string): JsonObject => {
	const next = changes
		.map((row) => String(row.effective_from))
		.filter((date) => date > day)
		.toSorted()[0];
	return {
		...employerOn(entity, changes, day),
		id: changes.find((row) => row.effective_from === day)?.id ?? null,
		effective_range: {
			from: day,
			to: next === undefined ? null : addDays(next, -1)
		}
	};
};

/**
 * A write to companies' changes, checked. The statutory parameters it sets on a change are those the company's law
 * declares on its date (`declaredWrite`); what the change already held, and what the changes before it told of the
 * company, stands. Each company is folded on the earliest day the write touches and at every later change date, and its
 * law's registered rules must hold on each.
 */
const companyWrite = Effect.fnUntraced(function* (
	read: Reader,
	verb: Verb,
	written: readonly Change[]
) {
	const got = yield* companies(read, written, { as_of: 'write' });
	const told = (row: JsonObject | undefined) =>
		isJsonObject(row?.statutory_parameters) ? row.statutory_parameters : {};
	yield* declaredWrite(
		read,
		'entity_statutory_parameters',
		got.entity.flatMap((entity) =>
			got.changes.flatMap(({ before, after }) => {
				if (after === undefined || after.entity_id !== entity.id) return [];
				const on = String(after.effective_from);
				const others = of(entity, got.was).filter((row) => row.id !== after.id);
				return [
					{
						law: entity.settings_code,
						on,
						values: told(after),
						before: { ...told(companyOn(others, on)), ...told(before) }
					}
				];
			})
		)
	);
	const entries = got.entity.flatMap((entity) => {
		const now = of(entity, got.now);
		const from = firstTouched(
			of(
				entity,
				got.changes.map(({ before }) => before)
			).map(companyChange),
			of(
				entity,
				got.changes.map(({ after }) => after)
			).map(companyChange)
		);
		if (from === undefined) return [];
		const later = now.map((row) => String(row.effective_from)).filter((day) => day > from);
		return [from, ...later.toSorted()].map((day) => entryOn(entity, now, day));
	});
	yield* validateRegistered(read, 'entity_change', verb, entries);
});

/**
 * After the write: the law's registered effects read the company as it stood and as it stands at each written change,
 * and the ledger syncs now for a change in force today, else on the change's day.
 */
const afterWrite = Effect.fnUntraced(function* (
	ctx: EffectCtx<'entity_change', 'create' | 'update' | 'delete'>,
	verb: Verb,
	written: readonly Change[]
) {
	const { entity, changes, now, was } = yield* companies(ctx.query, written);
	const entry = (held: readonly (JsonObject | undefined)[], row: JsonObject | undefined) => {
		const company = entity.find(({ id }) => id === row?.entity_id);
		return row === undefined || company === undefined
			? undefined
			: entryOn(company, of(company, held), String(row.effective_from));
	};
	yield* applyRegisteredEffects(
		ctx,
		verb,
		'entity_change',
		changes.map(({ before, after }) => ({ before: entry(was, before), after: entry(now, after) }))
	);
	const inForce = (row: JsonObject | undefined) =>
		row !== undefined && String(row.effective_from) <= ctx.today;
	if (verb !== 'create' && changes.some(({ before, after }) => inForce(before) || inForce(after)))
		yield* ctx.schedule('ledger', {}, { key: 'ledger' });
});

export default model('entity_change', {
	description: 'models.entity_change.description',
	icon: 'lucide:calendar-plus',
	record_label: 'record.effective_from',
	fields: {
		entity_id: { kind: 'ref', to: 'entity', inverse: 'changes', on_delete: 'cascade' },
		effective_from: { kind: 'date' },
		/** Each method is dated on its own: a change holds only the methods it changes, and one left out stands as the law's. */
		pay_methods: {
			kind: 'object',
			optional: true,
			fields: {
				overtime_hour_basis: {
					kind: 'enum',
					values: ['STATUTORY', 'CONTRACT_WEEKLY'],
					optional: true
				},
				rest_day_hourly_multiplier: {
					kind: 'number',
					min: 1,
					optional: true
				},
				night_differential_basis: {
					kind: 'enum',
					values: ['WORKED', 'CLOCK_SPAN', 'WHOLE_NIGHT'],
					optional: true
				},
				contribution_split: {
					kind: 'enum',
					values: ['EVEN', 'FIRST_RUN'],
					optional: true
				},
				health_billing: {
					kind: 'enum',
					values: ['CURRENT', 'ARREARS'],
					optional: true
				},
				benefit_exclusion: {
					kind: 'enum',
					values: ['POOLED', 'EXCESS_TAXED'],
					optional: true
				},
				/** Leave codes the employer pays in full where the law's row leaves them unpaid: its own policy, no statute. */
				paid_leave: { kind: 'text', many: true, optional: true }
			}
		},
		/** What the law's formulas read of the company: the fields its jurisdiction's entity statutory parameters declares. */
		statutory_parameters: {
			kind: 'json',
			shape: { kind: 'record', of: { kind: 'json' } },
			optional: true
		},
		/** The fields above, and the statutory parameters, taken away from this date. */
		clears: { kind: 'text', many: true, optional: true }
	},
	constraints: { one_change: { unique: ['entity_id', 'effective_from'] } },
	queries: {
		default: { fields: 'all', entity_id: { fields: ['settings_code'] } },
		row: { fields: 'all' },
		payroll: {
			fields: ['effective_from', 'clears', ...COMPANY_FIELDS],
			entity_id: { fields: ['settings_code'] }
		}
	},
	// every write is checked on the company it leaves, on its date and at every later change
	create: {
		fields: ['entity_id', 'effective_from', ...COMPANY_FIELDS, 'clears'],
		transform: function* (changes, ctx) {
			yield* companyWrite(ctx.query, 'create', changes).pipe(refusing(ctx));
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			yield* afterWrite(ctx, 'create', changes);
		}
	},
	update: {
		fields: ['effective_from', ...COMPANY_FIELDS, 'clears'],
		transform: function* (changes, ctx) {
			yield* companyWrite(ctx.query, 'update', changes).pipe(refusing(ctx));
			return changes.map(({ set }) => set);
		},
		effect: function* (changes, ctx) {
			yield* afterWrite(ctx, 'update', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			yield* companyWrite(ctx.query, 'delete', changes).pipe(refusing(ctx));
		},
		effect: function* (changes, ctx) {
			yield* afterWrite(ctx, 'delete', changes);
		}
	}
});
