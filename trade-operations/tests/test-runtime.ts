import { input_schema, type Id, type InstanceId } from '@norbital-ai/fuselage';
import { BigDecimal, Context, Effect, Layer, Schema } from 'effect';
import { TestWorkspace, type TestOptions, type TestPorts } from '@norbital-ai/fuselage-cli/test';
/** Each caller owns this workspace's scope and every engine service it acquired. */
export const workspace = Effect.fnUntraced(function* <P extends TestPorts = never>(
	options: TestOptions<P>
) {
	const services = yield* Layer.build(TestWorkspace.layer({ ...options }));
	return Context.get(services, TestWorkspace);
});
/** Named integration slots use the catalogue's text identity; other fixture references use UUIDs. */
export const fixtureId = <C extends string>(model: C, value: string) =>
	Schema.decodeUnknownSync(
		Schema.declare<Id<C>>((input): input is Id<C> =>
			Schema.is(
				input_schema(model === 'sys_integration' ? { kind: 'text' } : { kind: 'ref', to: model })
			)(input)
		)
	)(value);
/** A made-up ledger's id, as a connection read by its integration has it. */
export const ledgerId = Schema.decodeUnknownSync(
	Schema.declare((input): input is InstanceId<'kingdee'> =>
		Schema.is(input_schema({ kind: 'text' }))(input)
	)
);
/** A decimal equal to `expected`: its exact text, or a `BigDecimal` of the same value. */
export const decimalText = (expected: string) => ({
	asymmetricMatch: (value: unknown) =>
		value === expected ||
		(BigDecimal.isBigDecimal(value) &&
			BigDecimal.Equivalence(value, BigDecimal.fromStringUnsafe(expected))),
	toString: () => `Decimal(${expected})`,
	getExpectedType: () => 'Decimal'
});
/** Whether a decimal text holds the expected value, whatever its scale. */
export const sameDecimal = (
	value: string | BigDecimal.BigDecimal | null | undefined,
	expected: string
) =>
	value != null &&
	BigDecimal.Equivalence(
		typeof value === 'string' ? BigDecimal.fromStringUnsafe(value) : value,
		BigDecimal.fromStringUnsafe(expected)
	);
export function firstRow<A>(rows: readonly A[]) {
	const row = rows[0];
	if (row === undefined) throw new Error('Fixture row required');
	return row;
}
