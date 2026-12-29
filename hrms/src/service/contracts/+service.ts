import type { BigDecimal } from 'effect';
import { isJsonObject, type Json, type JsonObject } from '../foundation/+service.ts';

export const UNITS = ['DAY', 'CALENDAR_DAY', 'HOUR', 'MONEY', 'COUNT'] as const;
export type Unit = (typeof UNITS)[number];
export type Party = 'EMPLOYEE' | 'EMPLOYER';
export type Direction = 'ADD' | 'DEDUCT';
export type Lookup = Readonly<Record<string, Json>>;

export const ROUNDING_MODE_NAMES = ['HALF_UP', 'HALF_EVEN', 'UP', 'DOWN', 'TRUNCATE'] as const;
export type RoundingModeName = (typeof ROUNDING_MODE_NAMES)[number];
export interface Rounding {
	readonly mode: RoundingModeName;
	readonly scale: number;
}

/** HR's rounding modes as `BigDecimal.round` names them; TRUNCATE and DOWN both go toward zero. */
export const ROUNDING_MODES = {
	HALF_UP: 'half-from-zero',
	HALF_EVEN: 'half-even',
	UP: 'from-zero',
	DOWN: 'to-zero',
	TRUNCATE: 'to-zero'
} as const satisfies Record<Rounding['mode'], BigDecimal.RoundingMode>;

/** The non-row blocks of a jurisdiction's law document (`LawBlocks`). */
export const LAW_BLOCK_NAMES = [
	'conversions',
	'ledger',
	'deduction_cap',
	'lookup',
	'work_regions',
	'employee_statutory_parameters',
	'entity_statutory_parameters'
] as const;
export type LawBlockName = (typeof LAW_BLOCK_NAMES)[number];

export const DECLARED_TYPES = [
	'string',
	'number',
	'integer',
	'boolean',
	'object',
	'array',
	'null'
] as const;
export type DeclaredType = (typeof DECLARED_TYPES)[number];

/**
 * What a law declares of one statutory parameter, or of a value inside one: the part of JSON Schema the laws are
 * written in, and no other keyword. `title`, `description` and `default` are for the form; the write of a value checks
 * the rest.
 */
export interface Declared {
	readonly $schema?: string | undefined;
	readonly title?: string | undefined;
	readonly description?: string | undefined;
	readonly default?: Json | undefined;
	readonly type?: DeclaredType | readonly DeclaredType[] | undefined;
	readonly enum?: readonly Json[] | undefined;
	readonly format?: 'date' | undefined;
	readonly minimum?: number | undefined;
	readonly maximum?: number | undefined;
	readonly exclusiveMinimum?: number | undefined;
	readonly minLength?: number | undefined;
	readonly maxLength?: number | undefined;
	readonly pattern?: string | undefined;
	readonly items?: Declared | undefined;
	readonly properties?: { readonly [name: string]: Declared } | undefined;
	readonly required?: readonly string[] | undefined;
	readonly additionalProperties?: boolean | Declared | undefined;
	readonly propertyNames?: { readonly pattern: string } | undefined;
}

/**
 * The constants one settings row gives an expression: its shared rate tables, and the monthly deduction cap
 * (`DeductionCap`) as the rules that enforce it read it. `ctx.lookup` is this view.
 */
export const settingsConstants = (settings: JsonObject): Lookup => {
	const lookup = isJsonObject(settings.lookup) ? settings.lookup : {};
	return {
		...lookup,
		...(isJsonObject(lookup.constants) ? lookup.constants : {}),
		deduction_cap: isJsonObject(settings.deduction_cap) ? settings.deduction_cap : null
	};
};
