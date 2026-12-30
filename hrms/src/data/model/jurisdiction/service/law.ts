import { Deferred, Effect, Exit } from 'effect';
import type { ReadFailed } from '@norbital-ai/fuselage/errors';
import { refId, type JsonObject, type Refusal } from '../../../../service/foundation/+service.js';
import { idOf, queryRows, type Reader } from '../../../../service/reads/io.js';
import {
	LAW_DEPTH,
	LAW_ROWS,
	chained,
	changeOf,
	lawsOf,
	standing,
	type Law,
	type LawFamily
} from '../../../../service/law_fold/+service.js';

export { LAW_DEPTH, LAW_ROWS, chained, changeOf, lawsOf, standing, type Law, type LawFamily };

type LawReader = Pick<Reader, 'jurisdiction' | 'jurisdiction_change'>;
/**
 * What `lawsOf` reads, to spread into a request. Name the codes: a law's chain is about 400 KB, and a workspace holds
 * every seeded jurisdiction, so only a sync over every company reads them all.
 */
export const lawRead = (read: LawReader, codes: readonly string[]) => ({
	jurisdiction: read.jurisdiction({
		name: 'default',
		where: { code: { in: [...new Set(codes)] } },
		limit: 20
	}),
	jurisdiction_change: read.jurisdiction_change({
		name: 'default',
		where: { jurisdiction_code: { in: [...new Set(codes)] } },
		limit: 500
	})
});

type LawRows = Readonly<Record<'jurisdiction' | 'jurisdiction_change', readonly JsonObject[]>>;
type LawFailure = ReadFailed | Refusal;
type Laws = ReturnType<typeof lawsOf>;
const NO_LAW: LawRows = { jurisdiction: [], jurisdiction_change: [] };
/**
 * The laws each reader has read, by code, each folded once. A reader is one invocation's `ctx.query`: whoever asks again
 * in the invocation, beside the first asker or after it, reuses its read and folds, and nothing reaches the next one.
 */
const readLaws = new WeakMap<object, Map<string, Deferred.Deferred<Laws, LawFailure>>>();
/**
 * The laws these codes name, read and folded once per invocation. `ask` sends the caller's own request with `law`:
 * `lawRead` of `fresh`, the codes no asker of this reader has asked for. A code another asker reads is its answer. A
 * read that fails takes its codes back, so the next asker reads them again.
 */
export const lawsWith = Effect.fnUntraced(function* <A extends LawRows>(
	read: LawReader,
	codes: Iterable<unknown>,
	ask: (law: ReturnType<typeof lawRead>, fresh: readonly string[]) => Effect.Effect<A, LawFailure>
) {
	const held = readLaws.get(read) ?? new Map<string, Deferred.Deferred<Laws, LawFailure>>();
	readLaws.set(read, held);
	const wanted = [...new Set([...codes].map(String))];
	const fresh = wanted.filter((code) => !held.has(code));
	const own = Deferred.makeUnsafe<Laws, LawFailure>();
	for (const code of fresh) held.set(code, own);
	const answers = wanted.map((code) => [code, held.get(code) ?? own] as const);
	const got = yield* Effect.suspend(() => ask(lawRead(read, fresh), fresh)).pipe(
		Effect.onExit((exit) => {
			if (Exit.isFailure(exit)) for (const code of fresh) held.delete(code);
			return Effect.asVoid(Deferred.done(own, Exit.map(exit, lawsOf)));
		})
	);
	const folds = new Map<string, Laws>();
	for (const [code, answer] of answers) folds.set(code, yield* Deferred.await(answer));
	return { got, laws: (code: unknown, day: string) => folds.get(String(code))?.(code, day) };
});
/** `lawsWith` with nothing else to read: no trip when every code is already read. */
export const lawsAt = (read: LawReader, codes: Iterable<unknown>) =>
	lawsWith(read, codes, (law, fresh): Effect.Effect<LawRows, LawFailure> =>
		fresh.length === 0 ? Effect.succeed(NO_LAW) : queryRows(law)
	).pipe(Effect.map(({ laws }) => laws));

/**
 * The law each asker answers to: its company's jurisdiction as it stands on its day. Two reads, the companies' codes and
 * then their laws; one when the invocation has read those laws already.
 */
export const lawOn = Effect.fn('payroll.lawOn')(function* (
	read: LawReader & Pick<Reader, 'entity'>,
	asked: readonly { readonly entity: unknown; readonly on: unknown }[]
) {
	const entities = [...new Set(asked.flatMap(({ entity }) => refId(entity) ?? []))];
	if (entities.length === 0) return asked.map((): Law | undefined => undefined);
	const { entity: companies } = yield* queryRows({
		entity: read.entity({
			name: 'self_service',
			where: { id: { in: entities.map((id) => idOf('entity', id)) } },
			limit: 50
		})
	});
	const code = new Map(companies.map((row) => [String(row.id), row.settings_code]));
	const laws = yield* lawsAt(read, code.values());
	return asked.map(({ entity, on }) => laws(code.get(String(refId(entity))), String(on)));
});
