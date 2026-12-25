// A life: random things that happen to a company's people and runs, in any order. After every close, what each person was
// paid for every closed month must be what a company that never had anything wrong would have paid, to the cent.
import { isJsonObject, type JsonObject } from '../../src/lib/foundation.ts';
import { objectValue } from '../../src/lib/reads.ts';
import type { InputModel } from '../../src/data/model/payroll_run/service/inputs.ts';
import { nextMonth } from '../../src/data/model/payroll_run/service/pay_cycle.ts';
import { RECOVERY } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { OFF, RESIGNED, WORK, uuid } from '../kit.ts';
import {
	COMPANY,
	GROUPS,
	LAW,
	addDays,
	apply,
	close,
	hasLeft,
	owes,
	companyOf,
	linesIn,
	neverWrong,
	paidBy,
	paidFor,
	people,
	rangeOf,
	rosterDay,
	text,
	world,
	type Act,
	type Edit,
	type Payroll,
	type World
} from './world.ts';

/** Random numbers that a seed repeats. */
export const dice = (seed: number) => {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
	return {
		int,
		chance: (share: number) => next() < share,
		pick: <T>(list: readonly T[]) => list[int(0, list.length - 1)],
		cents: (from: number, to: number) => int(from * 100, to * 100) / 100
	};
};
export type Dice = ReturnType<typeof dice>;
/** What these lives change: every input of the list but the runs, which the lives make, close and reopen. */
export type Changed = Exclude<InputModel, 'payroll_run'>;

const FIRST = '2026-01';
const within = (row: JsonObject | undefined, name: string): JsonObject => {
	const value = row?.[name];
	return isJsonObject(value) ? value : {};
};

const daysBetween = (from: string, to: string) => {
	const days: string[] = [];
	for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
	return days;
};
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const monthEnd = (day: string) => addDays(`${nextMonth(day.slice(0, 7))}-01`, -1);

/** The months a pay group has among these runs, oldest first. */
const groupRuns = (group: string, held: readonly JsonObject[] = []) =>
	held
		.filter((run) => run.pay_group_id === group && run.kind === 'ON_CYCLE')
		.map((run) => text(run.period))
		.toSorted();

/** Everyone's first records, and what may happen after them. */
export const chance = (
	life: World,
	die: Dice,
	who: readonly string[],
	groups: readonly string[]
) => {
	let made = 20_000;
	const id = () => uuid(++made);
	const rows = (model: string) => life.rows[model] ?? [];
	const stintsOf = (person: string) =>
		rows('employment')
			.filter((row) => row.employee_id === person)
			.toSorted((a, b) => rangeOf(a).from.localeCompare(rangeOf(b).from));
	const termsOf = (stint: JsonObject) =>
		rows('contract_terms')
			.filter((row) => row.employment_id === stint.id)
			.toSorted((a, b) => text(a.effective_from).localeCompare(text(b.effective_from)));
	const put = (model: string, row: JsonObject): Edit => ({ model, put: row });

	/** A stint with its first terms and parameters. */
	const stint = (person: string, from: string, to: string | null, group: string): Edit[] => {
		const own = id();
		return [
			put('employment', {
				id: own,
				employee_id: person,
				entity_id: companyOf(group),
				employee_number: own.slice(-6),
				effective_range: { from, to },
				ending: to === null ? null : RESIGNED,
				service_started_on: null
			}),
			put('contract_terms', {
				id: id(),
				employment_id: own,
				effective_from: from,
				engagement: 'EMPLOYEE',
				pay_group_id: group,
				rate: { amount: die.cents(1800, 7000), unit: 'MONTHLY' },
				normal_hours_per_day: 8,
				normal_hours_per_week: 40,
				normal_days_per_week: 5,
				statutory_work_category: 'MANUAL_LABOUR',
				work_classification: 'EA_COVERED',
				wage_payment_method: 'BANK',
				allowances: {}
			}),
			put('statutory_parameters', {
				id: id(),
				employment_id: own,
				effective_from: from,
				parameters: { residency_status: 'CITIZEN', marital_status: 'SINGLE' }
			})
		];
	};
	/** A shift worker's month: every weekday, most of them with overtime. */
	const rosterMonth = (own: JsonObject, month: string): Edit[] => {
		const { from, to } = rangeOf(own);
		return daysBetween(`${month}-01`, monthEnd(`${month}-01`))
			.filter((day) => ![0, 6].includes(weekday(day)) && day >= from && (to === null || day <= to))
			.map((day) =>
				put(
					'roster_entry',
					rosterDay(
						dayId(own, day),
						{ id: text(own.id), company: text(own.entity_id) },
						day,
						8 + (die.chance(0.2) ? 2 : 0),
						0
					)
				)
			);
	};
	/** One roster row a stint and day. */
	const dayId = (own: JsonObject, day: string) =>
		`${text(own.id).slice(-6)}00-${day.slice(5, 7)}${day.slice(8, 10)}-4${day.slice(1, 4)}-8111-111111111111`;

	const born: Edit[] = who.flatMap((person) => [
		put('employee_profile', {
			id: person,
			name: 'Worker',
			date_of_birth: die.pick(['1990-01-01', '1991-03-15', '1991-02-10', '1968-05-01']) ?? null,
			gender: 'MALE',
			true_as_of: '2024-01-01'
		}),
		put('employee_balance', { id: id(), employee_id: person, kept_from: '2025-01-01' }),
		...stint(
			person,
			die.chance(0.7) ? '2025-01-01' : `2026-0${die.int(1, 3)}-${die.pick(['01', '12', '22'])}`,
			null,
			die.pick(groups.filter((group) => companyOf(group) === COMPANY)) ?? GROUPS[0]
		)
	]);
	const shiftWorkers = new Set(who.filter(() => die.chance(0.3)));

	/** The months there are, and a day in or near them: most often one already closed. */
	const lastClosed = () =>
		rows('payroll_run')
			.map((run) => text(run.period))
			.toSorted()
			.at(-1);
	const someDay = () => {
		const last = lastClosed();
		if (last !== undefined && die.chance(0.65)) {
			const from = Date.parse(`${FIRST}-01T00:00:00Z`);
			const days = (Date.parse(`${monthEnd(`${last}-01`)}T00:00:00Z`) - from) / 86_400_000;
			return addDays(`${FIRST}-01`, die.int(0, days));
		}
		return addDays(`${last ?? FIRST}-01`, die.int(-20, 75));
	};
	/** The stint a day falls in, or the nearest. */
	const stintOn = (person: string, day: string) => {
		const all = stintsOf(person);
		return all.findLast((row) => rangeOf(row).from <= day) ?? all[0];
	};
	const inside = (own: JsonObject, day: string) => {
		const { from, to } = rangeOf(own);
		return day < from ? from : to !== null && day > to ? to : day;
	};
	const isTheirs = (person: string) => {
		const own = new Set(stintsOf(person).map((row) => row.id));
		return (row: JsonObject) => own.has(row.employment_id ?? null);
	};
	/** Adds an entry, changes one's figure or day, or takes one away. */
	const entry = (model: string, code: string, person: string, amount: () => number): Edit[] => {
		const held = die.pick(
			rows(model).filter((row) => row.catalog_code === code && isTheirs(person)(row))
		);
		if (held !== undefined && die.chance(0.25)) return [{ model, remove: text(held.id) }];
		const day = someDay();
		const own = stintOn(person, day);
		if (own === undefined) return [];
		if (held !== undefined && die.chance(0.35))
			return [
				put(
					model,
					die.chance(0.5)
						? { ...held, quantity: amount() }
						: { ...held, incurred_on: inside(own, day) }
				)
			];
		return [
			put(model, {
				id: id(),
				employment_id: own.id ?? null,
				catalog_code: code,
				...(model === 'adhoc_catalog_entry' ? { description: code } : {}),
				quantity: amount(),
				incurred_on: inside(own, day),
				payroll_run_id: null
			})
		];
	};
	/** A term from a day: on the row dated that day, else a row of its own. */
	const agree = (person: string, set: JsonObject): Edit[] => {
		const day = someDay();
		const own = stintOn(person, day);
		if (own === undefined) return [];
		// as the workspace dates them, and now and then on any day
		const from = inside(own, die.chance(0.7) ? `${day.slice(0, 7)}-01` : day);
		const held = termsOf(own).find((row) => row.effective_from === from);
		return [
			put('contract_terms', {
				...(held ?? { id: id(), employment_id: own.id ?? null, effective_from: from }),
				...set
			})
		];
	};
	const unpaid = (person: string): Edit[] => {
		const held = die.pick(rows('leave_catalog_entry').filter(isTheirs(person)));
		if (held !== undefined && die.chance(0.4))
			return [{ model: 'leave_catalog_entry', remove: text(held.id) }];
		const day = someDay();
		const own = stintOn(person, day);
		if (own === undefined) return [];
		const from = die.chance(0.25) ? `${day.slice(0, 7)}-01` : day;
		const to = from.endsWith('-01') ? monthEnd(from) : addDays(from, die.int(0, 4));
		const half = die.chance(0.2);
		const taken = new Set(
			rows('leave_catalog_entry')
				.filter(isTheirs(person))
				.flatMap((row) => daysOf(row).map((one) => `${text(one.incurred_on)}/${text(one.part)}`))
		);
		const days = daysBetween(from, to)
			.filter((one) => inside(own, one) === one && ![0, 6].includes(weekday(one)))
			.flatMap((incurred_on) =>
				(half ? ['PM'] : ['AM', 'PM'])
					.filter((part) => !taken.has(`${incurred_on}/${part}`))
					.map((part) => ({ id: id(), incurred_on, part }))
			);
		return days.length === 0
			? []
			: [
					put('leave_catalog_entry', {
						id: id(),
						employment_id: own.id ?? null,
						catalog_code: die.chance(0.25) ? 'ANNUAL_LEAVE' : 'NPL',
						encashment: false,
						leave_catalog_entry_day: days
					})
				];
	};
	const daysOf = (row: JsonObject) =>
		Array.isArray(row.leave_catalog_entry_day)
			? row.leave_catalog_entry_day.filter(isJsonObject)
			: [];
	const worked = (person: string): Edit[] => {
		const day = someDay();
		const own = stintOn(person, day);
		// someone with no roster is taken to have worked: one day of it would leave every other day an absence
		if (own === undefined || !rows('roster_entry').some(isTheirs(person))) return [];
		const on = inside(own, day);
		const held = rows('roster_entry').find(
			(row) => row.employment_id === own.id && row.work_date === on
		);
		if (held !== undefined && die.chance(0.25))
			return [{ model: 'roster_entry', remove: text(held.id) }];
		const overtime = die.pick([0, 1, 2, 4]) ?? 0;
		// now and then rostered, and absent
		const hours = die.chance(0.15) ? 0 : 8 + overtime;
		return [
			put(
				'roster_entry',
				rosterDay(
					held === undefined ? dayId(own, on) : text(held.id),
					{ id: text(own.id), company: text(own.entity_id) },
					on,
					hours,
					hours === 0 ? 0 : overtime
				)
			)
		];
	};
	/** Leaves, comes back, leaves on another day, or is taken on again: by any group of either company. */
	const comesAndGoes = (person: string): Edit[] => {
		const last = stintsOf(person).at(-1);
		if (last === undefined) return [];
		const { from, to } = rangeOf(last);
		if (to !== null && die.chance(0.5)) {
			const again = addDays(to, die.pick([1, 1, 5, 20, 45]) ?? 1);
			return stint(person, again, null, die.pick(groups) ?? GROUPS[0]);
		}
		const day = someDay();
		// leaves by an exit, or the exit is cancelled: a stint ends only as its `ending` says
		const left = to !== null && die.chance(0.4) ? null : day < from ? from : day;
		return [
			put('employment', {
				...last,
				effective_range: { from, to: left },
				ending: left === null ? null : RESIGNED
			})
		];
	};
	const loan = (person: string): Edit[] => {
		const day = someDay();
		const own = stintOn(person, day);
		if (own === undefined) return [];
		const of = {
			entity_id: own.entity_id ?? null,
			employment_id: own.id ?? null
		};
		const loan_id = id();
		const on = inside(own, day);
		return [
			put('loan_catalog_entry', {
				id: loan_id,
				...of,
				catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
				quantity: 9000,
				repayment_period: { from: on, to: addDays(on, 62) }
			}),
			...[0, 31, 62].map((after) =>
				put('loan_catalog_entry_repayment', {
					id: id(),
					...of,
					loan_id,
					paid_on: addDays(on, after),
					amount: die.cents(50, 900)
				})
			)
		];
	};
	/** Now and then, a dated change made in a life is taken away, or moved to a month that has none. */
	const keyedWrongly = (model: string, on: string): Edit[] | undefined => {
		const held = die.pick(rows(model).filter((row) => text(row.effective_from) >= `${FIRST}-01`));
		if (held === undefined || die.chance(0.7)) return undefined;
		const stands = rows(model).some(
			(row) => row.effective_from === on && row.entity_id === held.entity_id
		);
		return stands
			? [{ model, remove: text(held.id) }]
			: [put(model, { ...held, effective_from: on })];
	};
	/** The law gives a scheme another rate from a month on, or starts the leave year in another. */
	const theLaw = (law: JsonObject): Edit[] => {
		const on = `${someDay().slice(0, 7)}-01`;
		const redated = keyedWrongly('jurisdiction_change', on);
		if (redated !== undefined) return redated;
		const held = rows('jurisdiction_change').find((row) => row.effective_from === on);
		return [
			put('jurisdiction_change', {
				...(held ?? { id: id(), jurisdiction_code: LAW, effective_from: on }),
				law
			})
		];
	};
	const rate = () =>
		theLaw({
			statutory_contribution_catalog: {
				FUND: { lookup: { rate: die.pick([0.04, 0.05, 0.06]) ?? 0.05 } }
			}
		});
	const leaveYear = () =>
		theLaw({
			leave_catalog: {
				ANNUAL_LEAVE: { lookup: { fiscal_year_start_month: die.pick([1, 4, 7]) ?? 1 } }
			}
		});
	/** The company pays unpaid leave itself from a month on, or no longer. */
	const companyPays = (): Edit[] => {
		const on = `${someDay().slice(0, 7)}-01`;
		const redated = keyedWrongly('entity_change', on);
		if (redated !== undefined) return redated;
		const held = rows('entity_change').find(
			(row) => row.entity_id === COMPANY && row.effective_from === on
		);
		return [
			put('entity_change', {
				...(held ?? { id: id(), entity_id: COMPANY, effective_from: on }),
				pay_methods: { paid_leave: die.chance(0.5) ? ['NPL'] : [] }
			})
		];
	};
	/** The spouse, children and others someone keeps: one more, one who earns, is disabled or goes, or a row deleted. */
	const family = (person: string): Edit[] => {
		const held = die.pick(rows('dependant').filter((row) => row.employee_id === person));
		if (held !== undefined && die.chance(0.2))
			return [{ model: 'dependant', remove: text(held.id) }];
		const day = someDay();
		if (held !== undefined && die.chance(0.6)) {
			const { from, to } = rangeOf(held);
			return [
				put('dependant', {
					...held,
					...(die.chance(0.4)
						? { effective_range: { from, to: to === null && day >= from ? day : null } }
						: { [die.pick(['has_income', 'disabled']) ?? '']: die.chance(0.5) })
				})
			];
		}
		return [
			put('dependant', {
				id: id(),
				employee_id: person,
				name: 'Member',
				relation: die.pick(['SPOUSE', 'CHILD', 'PARENT']) ?? null,
				has_income: die.chance(0.3),
				disabled: die.chance(0.3),
				effective_range: { from: day, to: null }
			})
		];
	};
	/** What the law is told of someone from a day: on the row dated that day, else a row of its own. */
	const told = (person: string): Edit[] => {
		const day = someDay();
		const own = stintOn(person, day);
		if (own === undefined) return [];
		const from = inside(own, day);
		const held = rows('statutory_parameters').find(
			(row) => row.employment_id === own.id && row.effective_from === from
		);
		return [
			put('statutory_parameters', {
				...(held ?? { id: id(), employment_id: own.id ?? null, effective_from: from }),
				parameters: {
					...within(held, 'parameters'),
					marital_status: die.pick(['SINGLE', 'MARRIED']) ?? null
				}
			})
		];
	};
	/** The week someone with no roster works, changed for everyone on it, or someone put on it. */
	const pattern = (person: string): Edit[] => {
		const held = rows('shift_pattern').find((row) => row.entity_id === COMPANY);
		const days = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'].map(
			(day) => [day, die.chance(day.startsWith('S') ? 0.2 : 0.9) ? WORK : OFF] as const
		);
		const own = held === undefined ? id() : text(held.id);
		return [
			put('shift_pattern', {
				...(held ?? {
					id: own,
					entity_id: COMPANY,
					code: 'WEEK',
					name: 'Week',
					effective_range: { from: '2025-01-01', to: null }
				}),
				pattern: { days: Object.fromEntries(days) }
			}),
			...(stintsOf(person).every((stint) => stint.entity_id === COMPANY)
				? agree(person, { shift_pattern_id: own })
				: [])
		];
	};
	/** One of these rows as it stands, with something else of it. */
	const another = (model: string, of: JsonObject, set: (row: JsonObject) => JsonObject) => {
		const held = rows(model).find((row) => row.id === of.id);
		return held === undefined ? [] : [put(model, { ...held, ...set(held) })];
	};
	type Changes = readonly (readonly [string, (person: string) => Edit[]])[];
	/** What may happen to each input of the list: one that nothing here changes does not compile. */
	const CHANGES: { readonly [M in Changed]: Changes } = {
		employee_profile: [
			[
				'birth date',
				(person) =>
					another('employee_profile', { id: person }, () => ({
						date_of_birth:
							die.pick(['1990-01-01', '1991-03-15', '1991-02-10', '1968-05-01']) ?? null
					}))
			]
		],
		employee_balance: [
			[
				'leave counted from',
				(person) => {
					const [held] = rows('employee_balance').filter((row) => row.employee_id === person);
					return held === undefined
						? []
						: [put('employee_balance', { ...held, kept_from: someDay() })];
				}
			]
		],
		dependant: [['family', family]],
		employment: [
			['employment', comesAndGoes],
			['employment', comesAndGoes]
		],
		contract_terms: [
			[
				'raise',
				(person) => agree(person, { rate: { amount: die.cents(1800, 7000), unit: 'MONTHLY' } })
			],
			[
				'late signing',
				(person) =>
					agree(person, {
						rate: { amount: die.cents(1800, 7000), unit: 'MONTHLY' },
						signed_on: addDays(someDay(), 20)
					})
			],
			[
				'allowance',
				(person) => agree(person, { allowances: { SUA: { amount: die.cents(50, 400) } } })
			],
			['docked for undertime', (person) => agree(person, { dock_undertime: die.chance(0.6) })],
			[
				'terms taken away',
				(person) => {
					const own = die.pick(stintsOf(person));
					const later = own === undefined ? [] : termsOf(own).slice(1);
					const row = die.pick(later);
					return row === undefined ? [] : [{ model: 'contract_terms', remove: text(row.id) }];
				}
			],
			[
				'group',
				(person) =>
					stintsOf(person).at(-1)?.entity_id === COMPANY
						? agree(person, {
								pay_group_id:
									die.pick(groups.filter((group) => companyOf(group) === COMPANY)) ?? GROUPS[0]
							})
						: []
			]
		],
		statutory_parameters: [['what the law is told', told]],
		roster_entry: [
			['overtime', worked],
			['overtime', worked]
		],
		leave_catalog_entry: [
			['unpaid leave', unpaid],
			['unpaid leave', unpaid]
		],
		leave_catalog_entry_day: [
			[
				'other days of leave',
				(person) => {
					const held = die.pick(rows('leave_catalog_entry').filter(isTheirs(person)));
					const [days] = unpaid(person).flatMap((edit) => ('put' in edit ? [edit.put] : []));
					return held === undefined ||
						days === undefined ||
						days.employment_id !== held.employment_id
						? []
						: another('leave_catalog_entry', held, () => ({
								leave_catalog_entry_day: days.leave_catalog_entry_day ?? null
							}));
				}
			]
		],
		claim_catalog_entry: [
			[
				'claim',
				(person) => entry('claim_catalog_entry', 'MEDICAL_CLAIM', person, () => die.cents(100, 900))
			],
			[
				'claim',
				(person) => entry('claim_catalog_entry', 'MEDICAL_CLAIM', person, () => die.cents(100, 900))
			]
		],
		adhoc_catalog_entry: [
			[
				'bonus',
				(person) => entry('adhoc_catalog_entry', 'BONUS', person, () => die.cents(100, 3000))
			],
			[
				'bonus',
				(person) => entry('adhoc_catalog_entry', 'BONUS', person, () => die.cents(100, 3000))
			],
			[
				'deduction',
				(person) => entry('adhoc_catalog_entry', 'RECOVER', person, () => die.cents(100, 4000))
			]
		],
		loan_catalog_entry: [['loan', loan]],
		loan_catalog_entry_repayment: [
			[
				'instalment',
				(person) => {
					const one = die.pick(rows('loan_catalog_entry_repayment').filter(isTheirs(person)));
					if (one === undefined) return [];
					return die.chance(0.3)
						? [{ model: 'loan_catalog_entry_repayment', remove: text(one.id) }]
						: [put('loan_catalog_entry_repayment', { ...one, amount: die.cents(50, 1500) })];
				}
			]
		],
		ledger_entry: [
			[
				'claim limit by hand',
				(person) => {
					const effective_on = someDay();
					return [
						put('ledger_entry', {
							id: id(),
							balance_id: { employee_id: person },
							source: `manual:${id()}`,
							operation: die.pick(['ADD', 'DEDUCT']) ?? null,
							account: 'claim',
							code: 'MEDICAL_CLAIM',
							period: `${LAW}.Y.${effective_on.slice(0, 4)}-01-01`,
							measure: 'limit',
							amount: die.cents(100, 900),
							effective_on
						})
					];
				}
			]
		],
		entity: [
			[
				'zone',
				() =>
					another('entity', { id: COMPANY }, () => ({
						time_zone: die.pick(['Asia/Kuala_Lumpur', 'Asia/Jakarta', 'Asia/Tokyo']) ?? null
					}))
			]
		],
		entity_change: [['company', companyPays]],
		pay_group: [
			[
				'cutoff',
				() =>
					another('pay_group', { id: die.pick(groups) ?? null }, (row) => ({
						payment_schedule: {
							...within(row, 'payment_schedule'),
							pay_cutoff_day: die.pick([1, 5, 21]) ?? 1
						}
					}))
			]
		],
		shift_definition: [
			[
				'shift',
				() =>
					another('shift_definition', { id: WORK }, (row) => ({
						variant: {
							...within(row, 'variant'),
							end_time: die.pick(['15:00', '16:00', '17:00']) ?? null
						}
					}))
			]
		],
		shift_pattern: [['week', pattern]],
		holiday: [
			[
				'holiday',
				() => {
					const held = die.pick(rows('holiday'));
					if (held !== undefined && die.chance(0.5))
						return [{ model: 'holiday', remove: text(held.id) }];
					return [
						put('holiday', {
							id: id(),
							entity_id: COMPANY,
							date: someDay(),
							name: 'Holiday',
							kind: 'PUBLIC_HOLIDAY',
							given_to: 'EVERYONE',
							published_at: '2025-12-01T00:00:00.000Z'
						})
					];
				}
			]
		],
		work_event: [
			[
				'heat',
				() => {
					const held = die.pick(rows('work_event'));
					if (held !== undefined && die.chance(0.4))
						return [{ model: 'work_event', remove: text(held.id) }];
					const from = someDay();
					return [
						put('work_event', {
							id: id(),
							entity_id: COMPANY,
							catalog_code: 'HEAT',
							description: 'A hot day',
							from,
							to: addDays(from, die.int(0, 2))
						})
					];
				}
			]
		],
		jurisdiction: [
			[
				'tax year',
				() =>
					rows('jurisdiction').map((row) =>
						put('jurisdiction', { ...row, tax_year_start_month: die.pick([1, 3, 4]) ?? 1 })
					)
			]
		],
		jurisdiction_change: [
			['rate', rate],
			['leave year', leaveYear]
		],
		statutory_finding: [
			[
				'finding',
				() => {
					const held = die.pick(
						rows('jurisdiction_change').filter((row) => isJsonObject(row.finding_id))
					);
					return held === undefined
						? rate().flatMap((edit) =>
								'put' in edit && !rows('jurisdiction_change').some((row) => row.id === edit.put.id)
									? [put(edit.model, { ...edit.put, finding_id: { status: 'CONFIRMED' } })]
									: []
							)
						: another('jurisdiction_change', held, (row) => ({
								finding_id: {
									status:
										within(row, 'finding_id').status === 'CONFIRMED' ? 'REJECTED' : 'CONFIRMED'
								}
							}));
				}
			]
		],
		obligation: [
			[
				'recovered by hand',
				() => {
					const task = die.pick(rows('obligation').filter((row) => row.state === 'OPEN'));
					return task === undefined ? [] : [put('obligation', { ...task, state: 'FULFILLED' })];
				}
			]
		]
	};
	const EDITS = Object.values(CHANGES).flat();

	const draft = (): Act | undefined => {
		const group = die.pick(groups) ?? GROUPS[0];
		const closed = groupRuns(group, rows('payroll_run')).at(-1);
		const open = groupRuns(group, life.drafts);
		if (closed !== undefined && die.chance(0.2)) return offCycle(group, closed);
		if (open.length > 1) return undefined;
		let period = closed === undefined ? FIRST : nextMonth(closed);
		while (open.includes(period)) period = nextMonth(period);
		return { act: 'draft', id: id(), group, period };
	};
	/** Off cycle: some people put right, some entries paid early. */
	const offCycle = (group: string, closed: string): Act | undefined => {
		// a leaver is put right on the month of their last day, however long ago it closed
		const lastMonths = who.flatMap((person) =>
			stintsOf(person).flatMap((own) => {
				const month = rangeOf(own).to?.slice(0, 7);
				return month !== undefined && month >= FIRST && month <= closed ? [month] : [];
			})
		);
		const period = die.pick([closed, nextMonth(closed), ...lastMonths]) ?? closed;
		const { from, to } = { from: `${period}-01`, to: monthEnd(`${period}-01`) };
		const here = (own: JsonObject) => {
			const range = rangeOf(own);
			return (
				own.entity_id === companyOf(group) &&
				range.from <= to &&
				(range.to === null || range.to >= from)
			);
		};
		const inGroup = (own: JsonObject) => termsOf(own).some((row) => row.pay_group_id === group);
		const named = who.filter((person) => stintsOf(person).some((own) => here(own) && inGroup(own)));
		const stayed = named.filter((person) =>
			stintsOf(person)
				.filter((own) => rangeOf(own).from <= to && (rangeOf(own).to ?? to) >= from)
				.every(here)
		);
		const entries = rows('adhoc_catalog_entry').filter(
			(row) => row.payroll_run_id === null && stayed.some((person) => isTheirs(person)(row))
		);
		const pays = entries.filter(() => die.chance(0.5)).map((row) => text(row.id));
		const right = named.filter(() => die.chance(0.4));
		return pays.length + right.length === 0
			? undefined
			: {
					act: 'draft',
					id: id(),
					group,
					period,
					off: { on: addDays(from, die.int(4, 40)), people: right, entries: pays }
				};
	};
	/** What the last edit changed of rows there were, as it was before. */
	let before: { readonly model: string; readonly id: string; readonly was: JsonObject }[] = [];
	const step = (): Act | undefined => {
		if (die.chance(0.62)) {
			if (before.length > 0 && die.chance(0.15)) {
				const edits = before.flatMap(({ model, id, was }) => another(model, { id }, () => was));
				before = [];
				return { act: 'edit', what: 'as it was', edits };
			}
			const [what, make] = die.pick(EDITS) ?? ['', () => []];
			const edits = make(die.pick(who) ?? '');
			before = edits.flatMap((edit) => {
				if (!('put' in edit)) return [];
				const { model, put: set } = edit;
				const held = rows(model).find((row) => row.id === set.id);
				if (held === undefined) return [];
				const changed = Object.keys(set).filter((name) => set[name] !== held[name]);
				const was = Object.fromEntries(changed.map((name) => [name, held[name] ?? null]));
				return [{ model, id: text(held.id), was }];
			});
			return edits.length === 0 ? undefined : { act: 'edit', what, edits };
		}
		if (die.chance(0.12)) {
			const closed = rows('payroll_run').toSorted((a, b) =>
				text(a.period).localeCompare(text(b.period))
			);
			const run = die.pick(closed.slice(-3));
			return run === undefined ? undefined : { act: 'reopen', id: text(run.id) };
		}
		if (life.drafts.length === 0 || die.chance(0.35)) return draft();
		if (die.chance(0.12)) {
			const run = die.pick(life.drafts);
			// a month in the middle stays: months close oldest first
			return run === undefined ? undefined : { act: 'drop', id: text(run.id) };
		}
		const run = die.pick(life.drafts);
		return run === undefined ? undefined : { act: 'close', id: text(run.id) };
	};
	const opening: Act[] = [{ act: 'edit', what: 'the first records', edits: born }];
	const roster = (): Act[] =>
		[...shiftWorkers].map((person) => ({
			act: 'edit',
			what: 'roster',
			edits: ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'].flatMap(
				(month) => stintsOf(person).flatMap((own) => rosterMonth(own, month))
			)
		}));
	return { opening, roster, step, changes: CHANGES };
};

/** What the last close, which `paid` these people, left wrong, if anything. */
export const wrong = (
	life: World,
	run: JsonObject,
	slips: readonly string[]
): string | undefined => {
	const right = neverWrong(life);
	const { rows } = life;
	const company = text(run.entity_id);
	const runs = new Map((rows.payroll_run ?? []).map((row) => [row.id ?? null, row]));
	const rightly = new Map((right.rows.payroll_run ?? []).map((row) => [row.id ?? null, row]));
	const held = Map.groupBy(
		(rows.payslip ?? []).filter(
			(slip) => runs.get(slip.payroll_run_id ?? null)?.entity_id === company
		),
		(slip) => text(slip.employee_id)
	);
	const never = Map.groupBy(
		(right.rows.payslip ?? []).filter(
			(slip) => rightly.get(slip.payroll_run_id ?? null)?.entity_id === company
		),
		(slip) => text(slip.employee_id)
	);
	for (const slip of right.rows.payslip ?? [])
		if (linesIn(slip).some((line) => line.period !== undefined && line.code !== RECOVERY))
			return `with nothing ever wrong, ${text(slip.employee_id)} was corrected: ${JSON.stringify(linesIn(slip).filter((line) => line.period !== undefined))}`;
	const lost = conserved(right, company);
	if (lost !== undefined) return lost;
	const closed = new Set(
		(rows.payroll_run ?? []).flatMap((row) =>
			row.kind === 'ON_CYCLE' && row.entity_id === company
				? [`${text(row.pay_group_id)}/${text(row.period)}`]
				: []
		)
	);
	const paid = new Set([
		...slips,
		// off cycle, whom it names; on cycle, whom its pay group paid last and who is not employed in its month
		...(Array.isArray(run.people) ? run.people.map(text) : []),
		...(run.kind === 'ON_CYCLE' ? awayFrom(life, run) : [])
	]);
	const has = paidFor(life);
	const should = paidFor(right);
	// a charge on the wages handed over in a month is compared with those wages, below; what follows from it, not at all
	const handed = new Set(paidSchemes(life));
	for (const person of new Set([...held.keys(), ...never.keys()])) {
		if (!paid.has(person)) continue;
		// a month paid in part off cycle, and not closed yet, is not finished
		const open = new Set(
			(held.get(person) ?? []).flatMap((slip) => {
				const by = runs.get(slip.payroll_run_id ?? null);
				return by?.kind === 'OFF_CYCLE' &&
					!closed.has(`${text(by.pay_group_id)}/${text(by.period)}`)
					? [text(by.period)]
					: [];
			})
		);
		const at = `${person} ${company} `;
		for (const key of new Set([...has.keys(), ...should.keys()])) {
			if (!key.startsWith(at) || open.has(key.slice(at.length))) continue;
			const [got, want] = [has.get(key), should.get(key)];
			for (const item of new Set([...(got?.keys() ?? []), ...(want?.keys() ?? [])])) {
				if (handed.has(item.split(' ')[0]?.replace(/_EMPLOYER$/, '') ?? '')) continue;
				const figures = [got?.get(item) ?? 0, want?.get(item) ?? 0] as const;
				if (Math.abs(figures[0] - figures[1]) > 0.0005)
					return `${key} ${item}: paid ${figures[0]}, should be ${figures[1]}`;
			}
			if (run.kind === 'OFF_CYCLE') continue;
			const period = key.slice(at.length);
			const charged = chargedOnHanded(
				(held.get(person) ?? []).filter(
					(slip) => runs.get(slip.payroll_run_id ?? null)?.period === period
				),
				(never.get(person) ?? []).filter(
					(slip) => rightly.get(slip.payroll_run_id ?? null)?.period === period
				),
				runs
			);
			for (const [item, want] of Object.entries(charged))
				if (Math.abs((got?.get(item) ?? 0) - want) > 0.0005)
					return `${key} ${item}: paid ${got?.get(item) ?? 0}, should be ${want}`;
		}
		const unrecovered = carried(life, held.get(person) ?? []);
		if (unrecovered !== undefined) return `${person}: ${unrecovered}`;
	}
	return undefined;
};
/**
 * What closed months took of someone's bonuses and instalments is every one dated in their days, each once. It is
 * counted here from the dates alone: a day two months both took, or neither, is the same mistake on both sides of the
 * comparison above.
 */
const conserved = ({ rows, drafts }: World, company: string): string | undefined => {
	const cutoffs = new Map(
		(rows.pay_group ?? []).map((row) => [
			row.id ?? null,
			Number(objectValue(row.payment_schedule).pay_cutoff_day)
		])
	);
	const windows = new Map(
		(rows.payroll_run ?? []).map((run) => {
			const { from, to } = objectValue(run.salary_coverage);
			// a group with a cutoff attends from that day of the month before to the day before it
			const cutoff = cutoffs.get(run.pay_group_id ?? null) ?? 1;
			const opens =
				cutoff > 1
					? `${addDays(text(from), -1).slice(0, 7)}-${String(cutoff).padStart(2, '0')}`
					: text(from);
			const closes = cutoff > 1 ? addDays(text(from), cutoff - 2) : text(to);
			return [
				run.id ?? null,
				{ period: text(run.period), opens, closes, until: text(to) }
			] as const;
		})
	);
	const runs = new Map((rows.payroll_run ?? []).map((run) => [run.id ?? null, run]));
	const slips = Map.groupBy(
		(rows.payslip ?? []).filter(
			(slip) => runs.get(slip.payroll_run_id ?? null)?.entity_id === company
		),
		(slip) => text(slip.employee_id)
	);
	for (const [person, paid] of slips) {
		const stints = (rows.employment ?? []).filter(
			(row) => row.employee_id === person && row.entity_id === company
		);
		const [own] = stints;
		const months = paid.flatMap((slip) => windows.get(slip.payroll_run_id ?? null) ?? []);
		const [first, last] = [months[0], months.at(-1)];
		// one stint, every month of it paid, on terms agreed as they began: nothing but the dates says what is taken
		if (own === undefined || stints.length > 1 || first === undefined || last === undefined)
			continue;
		if (months.some(({ period }, n) => n > 0 && period !== nextMonth(months[n - 1]?.period ?? '')))
			continue;
		const { from, to } = rangeOf(own);
		// a leaver's last month also takes what falls between its cutoff and the last day
		const closes = to !== null && to > last.closes && to <= last.until ? to : last.closes;
		if (
			(rows.contract_terms ?? []).some(
				(row) => row.employment_id === own.id && text(row.signed_on) !== ''
			)
		)
			continue;
		// another pay group of theirs that has not paid them yet pays, when its month closes, the days that month holds
		const paidIn = new Set(paid.map((slip) => runs.get(slip.payroll_run_id ?? null)?.pay_group_id));
		if (
			[...drafts, ...(rows.payroll_run ?? [])].some(
				({ pay_group_id: group }) =>
					!paidIn.has(group) &&
					(rows.contract_terms ?? []).some(
						(row) => row.employment_id === own.id && row.pay_group_id === group
					)
			)
		)
			continue;
		const reached = (row: JsonObject, day: string, opens: string) =>
			row.employment_id === own.id && day >= from && day >= opens && day <= closes;
		const lines = paid.flatMap(linesIn);
		const took = (code: string) =>
			lines
				.filter((line) => line.code === code)
				.reduce((sum, line) => sum + Math.abs(Number(line.amount)), 0);
		const dated = {
			// an entry dated before every month is paid by the first, and the law pays no bonus dated after an exit
			BONUS: (rows.adhoc_catalog_entry ?? [])
				.filter((row) => row.catalog_code === 'BONUS' && reached(row, text(row.incurred_on), ''))
				.filter((row) => to === null || text(row.incurred_on) <= to)
				.reduce((sum, row) => sum + Number(row.quantity), 0),
			LOAN_RECOVERY_FESTIVE_ADVANCE: (rows.loan_catalog_entry_repayment ?? [])
				.filter((row) => reached(row, text(row.paid_on), first.opens))
				.reduce((sum, row) => sum + Number(row.amount), 0)
		};
		for (const [code, should] of Object.entries(dated))
			if (Math.abs(took(code) - should) > 0.0005)
				return `${person} ${code}: ${took(code)} taken of the ${should} dated in the months paid`;
	}
	return undefined;
};
/**
 * Whom this run puts right though its pay group pays them no more: who has no day of employment in its company in its
 * month, and was paid last by its group, or by one with no run open while this run is the company's next.
 */
const awayFrom = ({ rows, drafts }: World, run: JsonObject) => {
	const open = drafts.filter((row) => row.kind === 'ON_CYCLE' && row.entity_id === run.entity_id);
	const place = (row: JsonObject) => `${text(row.pay_date)}/${text(row.id)}`;
	const isNext = open.every((row) => place(row) > place(run));
	const { from, to } = objectValue(run.salary_coverage);
	const groupOf = new Map<string, unknown>();
	const slips = Map.groupBy(rows.payslip ?? [], (slip) => slip.payroll_run_id ?? null);
	for (const by of (rows.payroll_run ?? []).toSorted(
		(a, b) => Number(a.run_number) - Number(b.run_number)
	))
		if (by.entity_id === run.entity_id && by.state === 'CLOSED' && by.id !== run.id)
			for (const slip of slips.get(by.id ?? null) ?? [])
				groupOf.set(text(slip.employee_id), by.pay_group_id);
	const here = new Set(
		(rows.employment ?? []).flatMap((stint) => {
			const range = rangeOf(stint);
			return stint.entity_id === run.entity_id &&
				range.from <= text(to) &&
				(range.to === null || range.to >= text(from))
				? [stint.employee_id]
				: [];
		})
	);
	return [...groupOf].flatMap(([person, group]) =>
		!here.has(person) &&
		(group === run.pay_group_id || (isNext && open.every((row) => row.pay_group_id !== group)))
			? [person]
			: []
	);
};
const paidSchemes = (life: World) =>
	(life.rows.jurisdiction_change ?? []).flatMap((change) => {
		const schemes = within(within(change, 'law'), 'statutory_contribution_catalog');
		return Object.keys(schemes).filter((code) => within(schemes, code).assessed === 'PAID');
	});

/**
 * What `HANDED_OVER` comes to for a month: a share of the ordinary wages its payslips handed over, group by group, to
 * someone the group pays in it and to someone it only puts right.
 */
const chargedOnHanded = (
	slips: readonly JsonObject[],
	months: readonly JsonObject[],
	runs: ReadonlyMap<JsonObject[string], JsonObject>
) => {
	const charged = { 'HANDED_OVER EMPLOYEE ': 0, 'HANDED_OVER_EMPLOYER EMPLOYER ': 0 };
	const groupOf = (slip: JsonObject) => runs.get(slip.payroll_run_id ?? null)?.pay_group_id;
	const codesOf = (slip: JsonObject) => {
		const points = within(slip, 'breakdown').checkpoints;
		return (Array.isArray(points) ? points : []).flatMap((point) =>
			isJsonObject(point) ? [point.code] : []
		);
	};
	for (const [group, own] of Map.groupBy([...months, ...slips], groupOf)) {
		const codes = own.map(codesOf).find((held) => held.length > 0) ?? [];
		const ordinary = new Set(codes.slice(0, codes.indexOf('ORDINARY_WAGES') + 1));
		const wages = slips
			.filter((slip) => groupOf(slip) === group)
			.flatMap(linesIn)
			.filter((line) => line.party === 'EMPLOYEE' && ordinary.has(line.subtotal ?? null))
			.reduce((sum, line) => sum + (line.direction === 'DEDUCT' ? -1 : 1) * Number(line.amount), 0);
		charged['HANDED_OVER EMPLOYEE '] -= Math.round(Math.max(0, wages) * 4 + 1e-6) / 100;
		charged['HANDED_OVER_EMPLOYER EMPLOYER '] += Math.max(0, Math.round(wages * 100) / 100);
	}
	return charged;
};

/** No payslip is below zero, and what one could not take back the next one does, unless HR took it over. */
const carried = (life: World, slips: readonly JsonObject[]): string | undefined => {
	const tasks = new Map(
		(life.rows.obligation ?? []).map((task) => [text(task.occurrence_key), task.state])
	);
	const runs = new Map((life.rows.payroll_run ?? []).map((row) => [row.id ?? null, row]));
	let outstanding = 0;
	let handedOver = 0;
	for (const slip of slips) {
		if (linesIn(slip).some((line) => Number(line.amount) < 0))
			return `a line below zero: ${JSON.stringify(linesIn(slip))}`;
		const lines = linesIn(slip).filter((line) => line.party === 'EMPLOYEE');
		const signed = (line: JsonObject) =>
			(line.direction === 'DEDUCT' ? -1 : 1) * Number(line.amount);
		const comes = lines.reduce((sum, line) => sum + signed(line), 0);
		if (Number(slip.net_pay) < 0 || Math.abs(comes - Number(slip.net_pay)) > 0.0005)
			return `a payslip of ${JSON.stringify(slip.net_pay)} whose lines come to ${comes}`;
		const recovery = lines.filter((line) => line.code === RECOVERY);
		outstanding += recovery.reduce((sum, line) => sum + signed(line), 0);
		const run = runs.get(slip.payroll_run_id ?? null);
		const task = `recovery:${text(slip.employment_id)}:${text(run?.period)}${run?.kind === 'ON_CYCLE' ? '' : `:${text(run?.id)}`}`;
		if (tasks.has(task)) handedOver = 1;
	}
	const own = linesIn(slips.at(-1) ?? {})
		.filter((line) => line.code === RECOVERY && line.period === undefined)
		.reduce((sum, line) => sum + Number(line.amount), 0);
	return handedOver === 0 && Math.abs(outstanding - own) > 0.0005
		? `${outstanding} still to take back, ${own} of it on the last payslip`
		: undefined;
};

export interface Life {
	readonly seed: number;
	readonly acts: readonly Act[];
	readonly closes: number;
	readonly fault?: string;
}

/** Lives the acts again and says what goes wrong first, if anything. An act that no longer applies is passed over. */
const relive = (payroll: Payroll, acts: readonly Act[]): string | undefined => {
	const life = world(payroll);
	for (const act of acts) {
		if (act.act === 'close') {
			const closed = closes(life, act.id);
			if (closed !== 'refused' && closed.fault !== undefined) return closed.fault;
		} else if (act.act !== 'drop' || life.drafts.some((row) => row.id === act.id)) apply(life, act);
	}
	return undefined;
};
/** Closes a draft, where closing is not refused, and says what it left wrong. */
const closeAndLook = (life: World, id: string): 'refused' | { readonly fault?: string } => {
	const run = life.drafts.find((row) => row.id === id);
	if (run === undefined) return 'refused';
	const slips = paidBy(life, run);
	if (run.kind === 'ON_CYCLE') {
		// months close oldest first
		const group = text(run.pay_group_id);
		const last = groupRuns(group, life.rows.payroll_run).at(-1);
		const next = last === undefined ? groupRuns(group, life.drafts)[0] : nextMonth(last);
		if (run.period !== next) return 'refused';
	} else if (slips.some((slip) => owes(slip) && !hasLeft(life, run, slip.employee_id)))
		// off cycle, nothing is left for a later payslip to take back
		return 'refused';
	life.drafts.splice(life.drafts.indexOf(run), 1);
	close(life, run, slips);
	const fault = wrong(
		life,
		run,
		slips.map((slip) => slip.employee_id)
	);
	return fault === undefined ? {} : { fault };
};
/** The same, where payroll itself stops: that is a fault too. */
const closes = (life: World, id: string): 'refused' | { readonly fault?: string } => {
	try {
		return closeAndLook(life, id);
	} catch (error) {
		return { fault: `payroll stops: ${String(error)}` };
	}
};

/** One random life, from its seed: until it has closed its runs, or something is wrong. */
export const live = (seed: number, payroll: Payroll, short = true): Life => {
	const die = dice(seed);
	const life = world(payroll);
	const { opening, roster, step } = chance(
		life,
		die,
		people(short ? 3 : 1),
		// a long one closes more than a year of months
		short ? GROUPS : GROUPS.slice(0, 1)
	);
	const acts: Act[] = [];
	const last = short ? die.int(3, 9) : die.int(15, 17);
	let count = 0;
	const does = (act: Act) => {
		acts.push(act);
		if (act.act !== 'close') {
			apply(life, act);
			return undefined;
		}
		const closed = closes(life, act.id);
		if (closed === 'refused') return undefined;
		count++;
		return closed.fault;
	};
	for (const act of opening) does(act);
	for (const act of roster()) does(act);
	while (count < last) {
		const act = step();
		const fault = act === undefined ? undefined : does(act);
		if (fault !== undefined) return { seed, acts, closes: count, fault };
	}
	return { seed, acts, closes: count };
};

/** A fault without its figures and names. */
const kindOf = (fault: string | undefined) => fault?.replace(/[-\d.]+/g, '');
/** The fewest of a life's acts that still go wrong the same way, for reading. */
export const shortest = (life: Life, payroll: Payroll): string => {
	let acts = life.acts;
	for (
		let size = Math.ceil(acts.length / 2);
		size >= 1;
		size = size === 1 ? 0 : Math.ceil(size / 2)
	)
		for (let at = acts.length - size; at >= 1; at -= size) {
			const fewer = [...acts.slice(0, at), ...acts.slice(at + size)];
			if (kindOf(relive(payroll, fewer)) === kindOf(life.fault)) acts = fewer;
		}
	const brief = (act: Act) =>
		act.act !== 'edit'
			? JSON.stringify(act)
			: `${act.what} ${JSON.stringify(act.edits, (name, value: unknown) =>
					value === null
						? undefined
						: name === 'leave_catalog_entry_day' && Array.isArray(value)
							? value
									.filter(isJsonObject)
									.map((day) => `${text(day.incurred_on)} ${text(day.part)}`)
									.join(', ')
							: value
				)}`;
	return [
		`HR_SEED=${life.seed}: ${relive(payroll, acts) ?? life.fault}`,
		...acts.slice(1).map(brief)
	]
		.join('\n')
		.replaceAll('11111111-1111-4111-8111-0000000', '#');
};
