import type { Lookup } from '../../../../lib/contracts.js';
import { lookupOf, UNITS } from '../../../../lib/contracts.js';
import { contextReads } from '../../jurisdiction/service/expressions.js';
import { programOf } from '../../jurisdiction/service/programs.js';
import { isJsonObject, monthEndOf } from '../../../../lib/foundation.js';
import {
	eventOn,
	eventsOf,
	periodOn
} from '../../employee_profile/employee_balance/service/core.js';
import { partsOf } from './pay_cycle.js';
import { InputMissing, LawInvalid } from './refusals.js';
import {
	amount,
	basisDays,
	eligible,
	evaluateNumber,
	floorMinor,
	line,
	ownMonthWeight,
	paidShare,
	paidShareOf,
	payBasis,
	rateOf,
	round,
	salaryOf,
	signed,
	unemployedDays,
	unpaidByDate,
	type EntryDue,
	type LeaveDue,
	type LeaveRow,
	type PayLine,
	type PayrollInput,
	type PayrollResult,
	type Slot,
	type SlotShare,
	type StatutoryResult,
	type SubtotalResult,
	type TimeOff
} from './rates.js';
import type { PayLaw, Terms } from './run_loader.js';

export {
	isWorkingDay,
	offDaysFor,
	paidShareOf,
	statutoryOrder,
	subtotalChain,
	type PayrollInput
} from './rates.js';

/** Enriches each work day with the hour/day rate and monthly wage of the contract terms and month it was worked under. */
function enrichWorkDays(
	input: PayrollInput,
	basis: ReturnType<typeof payBasis>,
	coverage: { readonly from: string; readonly to: string }
) {
	const paidYm = coverage.from.slice(0, 7);
	const defaultTerms = input.employment.terms;
	const defaultRates = {
		hour_rate: basis.overtime_hour_rate,
		day_rate: basis.day_rate,
		month_wage: basis.month_wage
	};
	type DayRates = typeof defaultRates;
	const ratesByTerms = new Map<Terms, Map<string, DayRates>>();
	const wagesByDay = new Map<string, number>();
	const days = input.work.days.map((day) => {
		const { terms = defaultTerms, ...rest } = day;
		const ym = day.date.slice(0, 7);
		let rates: DayRates | undefined;
		if (terms === defaultTerms && ym === paidYm) {
			rates = defaultRates;
		} else {
			let byMonth = ratesByTerms.get(terms);
			if (byMonth === undefined) {
				byMonth = new Map();
				ratesByTerms.set(terms, byMonth);
			}
			rates = byMonth.get(ym);
			if (rates === undefined) {
				const own = payBasis(
					{ ...input, employment: { ...input.employment, terms } },
					ym === paidYm ? coverage : { from: `${ym}-01`, to: monthEndOf(ym) }
				);
				rates = {
					hour_rate: own.overtime_hour_rate,
					day_rate: own.day_rate,
					month_wage: own.month_wage
				};
				byMonth.set(ym, rates);
			}
		}
		wagesByDay.set(day.date, rates.month_wage);
		return { ...rest, hour_rate: rates.hour_rate, day_rate: rates.day_rate };
	});
	return { days, wagesByDay };
}

/** An entry with the row of the law it names. */
type Priced =
	| { readonly family: 'leave_catalog'; readonly row: LeaveRow; readonly entry: LeaveDue }
	| {
			readonly family: 'claim_catalog';
			readonly row: PayLaw['rows']['claim_catalog'][number];
			readonly entry: EntryDue;
	  }
	| {
			readonly family: 'adhoc_catalog';
			readonly row: PayLaw['rows']['adhoc_catalog'][number];
			readonly entry: EntryDue;
	  };

/** Leave entries present the derived half-day quantity to catalogue expressions: it is derived, never stored. */
const withDays = (entry: LeaveDue): LeaveDue =>
	entry.days === undefined ? entry : { ...entry, quantity: entry.days.length / 2, unit: 'DAY' };

export function calculatePayroll(input: PayrollInput): PayrollResult {
	const { law, run, employer } = input;
	const { chain, places, settings, rounding } = law;
	const coverage = run.salary_coverage;
	const offCycle = run.kind === 'OFF_CYCLE';
	const settingsLookup: Lookup = lookupOf(settings);
	const balance = input.balance.account;
	// leave the employer pays in full by its own policy (`pay_methods.paid_leave`) where the law's row leaves it unpaid:
	// no statute requires it, and it only ever pays more than the law
	const companyPaid = new Set(employer.pay_methods?.paid_leave ?? []);
	const leaveCatalog =
		companyPaid.size === 0
			? law.rows.leave_catalog
			: law.rows.leave_catalog.map((row) =>
					companyPaid.has(row.code) ? { ...row, paid_share: '' } : row
				);
	const leaveRows =
		companyPaid.size === 0 ? law.leave : new Map(leaveCatalog.map((row) => [row.code, row]));
	// expressions read service entitlement dates, not the latest contract's start
	const read = (held: PayrollInput['employment']) => ({
		...held,
		effective_range: { ...held.effective_range, from: held.service_started_on }
	});
	const employment = read(input.employment);
	const subject = { employee: input.employee, employment, employer };
	/** The stint in force on a day, as it stood then: none where the day is in no stint of theirs. */
	const heldOn = (date: string | undefined) =>
		input.employed?.find(
			(one) => date !== undefined && one.from <= date && (one.to === null || date <= one.to)
		)?.employment;
	/**
	 * Whom a dated entry or a leave day is about: the person on the stint in force on its date, as it stood then. One
	 * dated in no stint of theirs is about the person as the payslip is paid.
	 */
	const subjectOn = (date: string | undefined) => {
		const held = heldOn(date);
		return held === undefined ? subject : { ...subject, employment: read(held) };
	};
	const basis = payBasis(input, coverage);
	const salary = offCycle ? undefined : salaryOf(input, coverage, basis.working_days);
	// What depends on the month a day falls in is priced in that month, never in the run's attendance window: a day
	// worked carries the hour and day rate of the contract version it was worked under, worked out over its own month.
	const { days: enrichedDays, wagesByDay } = enrichWorkDays(input, basis, coverage);
	const work = { days: enrichedDays };
	// the constants view: a row reads the jurisdiction's settings fields under ctx.lookup, then its own lookup
	const settingsView = law.constants;
	const leaveUsed = input.balance.leave;
	const windowsOf = (held: PayrollInput['employment']) => ({
		scope: settings.code,
		started: held.service_started_on,
		events: eventsOf(held)
	});
	const person = windowsOf(input.employment);
	/** A leave day falls in the windows of the stint in force on it. */
	const personOn = (date: string) => windowsOf(heldOn(date) ?? input.employment);
	const order = (slot: Slot) => `${slot.date}:${slot.part === 'PM' ? 1 : 0}`;
	/** Days of a row already used in a slot's window before it: what the balance holds less the days at or after it. */
	const usedBefore = (row: LeaveRow, slot: Slot): number => {
		const lookup = lookupOf(row),
			period = periodOn(lookup, personOn(slot.date), slot.date);
		// ponytail: a day posted after this run's window still counts as used; read those slots if a rule needs it exact
		const after = input.entries.leave_catalog_entry
			.filter((entry) => entry.catalog_code === row.code)
			.flatMap((entry) => entry.days ?? [])
			.filter(
				(other) =>
					order(other) >= order(slot) &&
					periodOn(lookup, personOn(other.date), other.date) === period
			).length;
		return Math.max(0, (leaveUsed[row.code]?.[period]?.used ?? 0) - after / 2);
	};
	const shareOf: SlotShare = (row, entry, slot) =>
		paidShareOf(row, () => {
			const lookup = lookupOf(row);
			return {
				subject: subjectOn(slot.date),
				entry: withDays(entry),
				lookup: { ...settingsView, ...lookup },
				calendar_days: basis.calendar_days,
				working_days: basis.working_days,
				month_wage: basis.month_wage,
				day_rate: basis.day_rate,
				hour_rate: basis.hour_rate,
				work,
				work_events: input.work_events,
				run,
				as_of: slot.date,
				event: eventOn(lookup, personOn(slot.date).events, slot.date) ?? null,
				...(contextReads(row.paid_share ?? '').has('used') ? { used: usedBefore(row, slot) } : {})
			};
		});
	const unpaid = unpaidByDate(input, leaveRows, shareOf);
	// the run's priced leave slots: a statutory base that counts a leave code's days reads them here
	const leave = input.entries.leave_catalog_entry.flatMap((entry) => {
		const row = leaveRows.get(entry.catalog_code);
		if (row === undefined || entry.encashment === true) return [];
		return (entry.days ?? []).map((slot) => ({
			code: row.code,
			date: slot.date,
			part: slot.part,
			paid_share: shareOf(row, entry, slot)
		}));
	});
	const proration = settings.conversions?.proration;
	// the share of the period paid, by the statute's basis: an allowance that reads it falls with the salary
	const paid_share = paidShare(input, coverage, proration, unpaid, basis);
	const counted = salary === undefined ? [] : basisDays(input, coverage, salary.basis);
	const prorationDays = salary === undefined ? 0 : unemployedDays(input, counted);
	// a missed day is a share of the period's days (calendar or working, by the basis); only `DAY_RATE` prices it at
	// the statute's day rate. A half-month or ten-day cycle shares out its own part of the month's salary
	const parts = partsOf(employer.payment_schedule);
	const unit =
		salary === undefined
			? 0
			: salary.basis === 'DAY_RATE' || counted.length === 0
				? // the statute's day rate holds the rated allowances; the salary's share of it is what a missed day takes
					basis.day_rate *
					(rateOf(input).unit === 'MONTHLY' && basis.month_wage > salary.amount && salary.amount > 0
						? salary.amount / basis.month_wage
						: 1)
				: salary.amount / parts / counted.length;
	// days not employed and absent days take no more than the period's basic: no checkpoint goes below zero
	const periodBasic = salary === undefined ? 0 : salary.amount / parts;
	// a jurisdiction rounds a day's rate before it multiplies the days (`RATE`, the default) or only the amount (`AMOUNT`)
	const rateFirst = settings.conversions?.rounding?.day_rate !== 'AMOUNT';
	const perDay = (value: number) => (rateFirst ? round(rounding, value) : value);
	// a day not employed at the statute's day rate is priced as a no-pay day is: the rate to the minor unit, times the days
	// a version that starts inside the period: the period pays the first version's salary, and each later version adds
	// the difference of its day rate for its own days. The period's basic is the last version's, so the proration
	// gives back what that overstates.
	const dayPrice = (value: number) => (salary?.basis === 'DAY_RATE' ? perDay(value) : value);
	const amountOf = (terms: Terms) =>
		salaryOf({ ...input, employment: { ...input.employment, terms } }, coverage).amount;
	const inPeriod = (input.employed ?? [])
		.flatMap((version) =>
			version.terms === undefined
				? []
				: [
						{
							from: version.from,
							terms: version.terms,
							days: counted.filter(
								(day) => version.from <= day && (version.to === null || day <= version.to)
							).length
						}
					]
		)
		.filter((version) => version.days > 0)
		.toSorted((a, b) => a.from.localeCompare(b.from));
	const [firstVersion] = inPeriod;
	const earlierTerms =
		salary === undefined || salary.amount <= 0 || firstVersion === undefined || inPeriod.length < 2
			? 0
			: (() => {
					const baseAmount = amountOf(firstVersion.terms);
					const baseDay = dayPrice((unit * baseAmount) / salary.amount);
					return (
						salary.amount -
						baseAmount -
						inPeriod
							.slice(1)
							.reduce(
								(total, version) =>
									total +
									version.days *
										(dayPrice((unit * amountOf(version.terms)) / salary.amount) - baseDay),
								0
							)
					);
				})();
	const proration_amount = Math.min(periodBasic, prorationDays * dayPrice(unit) + earlierTerms);
	/** The terms agreed for a day: those of the contract version in force on it. */
	const termsOn = (date: string) =>
		input.employed?.find(
			(held) =>
				held.terms !== undefined && held.from <= date && (held.to === null || date <= held.to)
		)?.terms;
	/**
	 * A missed or no-pay day's rate on its own date: the salary of the version in force on it (a day before a raise at the
	 * old salary), as a day of its own month.
	 */
	const rateOn = (date: string) => {
		const terms = salary === undefined || salary.amount <= 0 ? undefined : termsOn(date);
		return (
			(salary === undefined || terms === undefined
				? unit
				: (unit * amountOf(terms)) / salary.amount) *
			(salary === undefined || salary.basis === 'DAY_RATE'
				? 1
				: ownMonthWeight(input, coverage, salary.basis, date))
		);
	};
	// an absent day's rate goes to the minor unit like a no-pay day's
	const absent = input.work.days
		.filter((day) => day.day_type === 'ABS')
		.reduce((total, day) => total + perDay(rateOn(day.date)), 0);
	const hasProrated = places.has('PRORATED');
	const hasPaidBasic = places.has('PAID_BASIC');
	// When every scheduled non-holiday working day in the period's salary coverage is 100% unpaid, basic pay for the
	// period is zero: the last unpaid leave entry covering days in this period absorbs the remaining basic at PAID_BASIC,
	// or PRORATED absorbs it via abs_amount when the full-period absence has no unpaid leave entry.
	const lastCurrentUnpaidLeave =
		input.full_period_unpaid === true && hasPaidBasic
			? input.entries.leave_catalog_entry
					.filter((raw) => {
						if (raw.encashment === true) return false;
						const catalog = leaveRows.get(raw.catalog_code);
						if (catalog === undefined) return false;
						return (raw.days ?? []).some(
							(slot) =>
								slot.date >= coverage.from &&
								slot.date <= coverage.to &&
								shareOf(catalog, raw, slot) < 1
						);
					})
					.at(-1)
			: undefined;
	const preservedHolidayPay =
		input.full_period_unpaid === true && (input.full_period_unpaid_paid_holidays ?? 0) > 0
			? Math.min(
					periodBasic,
					round(rounding, (input.full_period_unpaid_paid_holidays ?? 0) * perDay(unit))
				)
			: 0;
	const abs_amount =
		input.full_period_unpaid === true && lastCurrentUnpaidLeave === undefined
			? Math.max(0, periodBasic - proration_amount - preservedHolidayPay)
			: Math.min(periodBasic - proration_amount, absent);
	// a no-pay day takes the same share of the salary: an allowance that reads `ctx.paid_share` loses its own share
	// on its own line, so the wage the day rate divides (allowances included) is not what the line deducts
	const baseFields = {
		subject,
		allowance: law.rows.allowance_catalog,
		balances: balance,
		calendar_days: basis.calendar_days,
		working_days: basis.working_days,
		month_wage: basis.month_wage,
		day_rate: basis.day_rate,
		hour_rate: basis.hour_rate,
		paid_share,
		proration_amount,
		abs_amount,
		leave,
		work,
		work_events: input.work_events,
		run,
		as_of: coverage.to
	};
	const base = (base_pay: unknown, lookup: Lookup | undefined) => ({
		...baseFields,
		lookup: { ...settingsView, ...lookup },
		base_pay
	});
	const openingPay =
		salary === undefined
			? 0
			: hasProrated
				? salary.amount
				: salary.amount * paidShare(input, coverage, salary.basis, unpaid, basis);
	const lines: PayLine[] = [];
	// what this run's ad hoc entries post to an account (`CODE.side`), such as a benefit in kind a tax row counts
	const posted: Record<string, Record<string, number>> = {};
	// leave paid out in money by this run (a cash-out at exit or on request): a levy that stops at wages reads it
	let encashment = 0;
	const values = new Map<string, number>();
	const results: SubtotalResult[] = [];
	const subtotalsObj: Record<string, number> = {};
	const computedBy = new Map<string, number>();
	const baseSubtotal = chain[0];
	if (baseSubtotal === undefined)
		throw new LawInvalid({ message: 'A payroll run needs subtotals.' });

	const roots = {
		allowance_catalog: programOf('allowance_catalog')?.roots,
		overtime_catalog: programOf('overtime_catalog')?.roots,
		leave_catalog: programOf('leave_catalog')?.roots,
		claim_catalog: programOf('claim_catalog')?.roots,
		adhoc_catalog: programOf('adhoc_catalog')?.roots
	};
	let byRateCache: readonly (typeof work.days)[] | undefined;
	const workDaysByRate = () => {
		if (byRateCache === undefined) {
			const grouped = Map.groupBy(
				work.days,
				(day) =>
					`${String(day.hour_rate)}/${String(day.day_rate)}/${String(wagesByDay.get(day.date))}`
			);
			byRateCache = [...grouped.values()];
		}
		return byRateCache;
	};
	/** The row of the law an entry or an instalment names: the run stops where the law in force holds none. */
	const named = <Row>(
		rows: ReadonlyMap<string, Row>,
		code: string,
		what: string,
		dated: string | undefined
	): Row => {
		const row = rows.get(code);
		if (row === undefined)
			throw new InputMissing({
				message: `${code}: the ${what} dated ${dated} names a row that is not in the law in force on ${run.pay_date}.`
			});
		return row;
	};
	const leaveEntries = input.entries.leave_catalog_entry.map((raw) => ({
		raw,
		entry: withDays(raw)
	}));
	const openRepayments = offCycle
		? []
		: input.entries.loan_catalog_entry_repayment.filter(
				(repayment) => !(repayment.paid_on != null && repayment.paid_on > coverage.to)
			);
	const loansById =
		openRepayments.length === 0
			? undefined
			: new Map(input.entries.loan_catalog_entry.map((row) => [row.id, row]));

	for (const [chainIndex, subtotal] of chain.entries()) {
		const { code } = subtotal;
		const previousValue =
			subtotal.previous === undefined ? 0 : (values.get(subtotal.previous) ?? 0);
		const subtotalsSnapshot = { ...subtotalsObj };
		const baseContext = {
			...base(previousValue, settingsLookup),
			subtotals: subtotalsSnapshot
		};
		const rawComputed =
			chainIndex === 0 && subtotal.calculation === undefined
				? openingPay
				: evaluateNumber(
						subtotal.calculation,
						chainIndex === 0 ? { ...baseContext, base_pay: openingPay } : baseContext,
						`${code}.calculation`
					);
		// round each subtotal delta to the law's minor unit so lines and checkpoints agree to the cent
		const computed = round(rounding, round(rounding, previousValue + rawComputed) - previousValue);
		computedBy.set(code, computed);
		if (computed !== 0)
			lines.push(
				line({
					code,
					label: subtotal.name,
					subtotal: code,
					amount: Math.abs(computed),
					direction: computed < 0 ? 'DEDUCT' : 'ADD',
					incurred_on: coverage.from,
					coverage,
					source: input.employment.id,
					model: 'employment'
				})
			);
		const subtotalLines: PayLine[] = [];
		/** What the checkpoint stands at with the lines priced so far: the room a deduction from the basic has. */
		const standing = () =>
			previousValue +
			computed +
			subtotalLines.reduce((total, l) => total + signed(l.direction, l.amount), 0);
		for (const producer of offCycle ? [] : (law.producers.get(code) ?? [])) {
			const { model, row } = producer;
			const context = {
				...base(previousValue + computed, row.lookup),
				...(model === 'overtime_catalog' ? { hour_rate: basis.overtime_hour_rate } : {}),
				subtotals: subtotalsSnapshot
			};
			if (!eligible(row.eligibility, context, `${row.code}.eligibility`, roots[model])) continue;
			// an overtime row prices the days at their own rates: one evaluation for each rate the window holds
			const byRate = model === 'overtime_catalog' ? workDaysByRate() : undefined;
			const value =
				byRate === undefined || byRate.length === 0
					? evaluateNumber(row.conversion, context, `${row.code}.conversion`, roots[model])
					: byRate.reduce((total, days) => {
							const [first] = days;
							return (
								total +
								evaluateNumber(
									row.conversion,
									{
										...context,
										hour_rate: Number(first?.hour_rate),
										day_rate: Number(first?.day_rate),
										month_wage: wagesByDay.get(String(first?.date)) ?? basis.month_wage,
										work: { days }
									},
									`${row.code}.conversion`,
									roots[model]
								)
							);
						}, 0);
			if (value === 0) continue;
			subtotalLines.push(
				line({
					code: row.code,
					label: row.code,
					subtotal: code,
					amount: round(rounding, value),
					direction:
						producer.model === 'overtime_catalog' && producer.row.direction === 'DEDUCT'
							? 'DEDUCT'
							: 'ADD',
					incurred_on: coverage.to,
					coverage,
					source: row.code,
					model
				})
			);
		}

		const price = (item: Priced, raw?: LeaveDue) => {
			const { entry } = item;
			// unpaid days come off the basic whatever the row's own subtotal (that one takes its payout): a statutory
			// base reads the reduced amount, never a deduction after it
			const taken = item.family === 'leave_catalog' && item.entry.encashment !== true;
			if ((taken && hasPaidBasic ? 'PAID_BASIC' : item.row.subtotal) !== code) return;
			if (offCycle && !(item.family === 'adhoc_catalog' && item.row.off_cycle_eligible === true))
				return;
			const catalogCode = item.row.code;
			if (item.family === 'leave_catalog' && taken) {
				// leave taken prices no line of its own: only its unpaid part, here, and a cash-out, below
				if (!hasPaidBasic) return;
				// a no-pay leave posts its unpaid amount as the catalog line
				const slots = item.entry.days ?? [];
				// the day's rate to the currency's minor unit, then each date's own share of it, rounded: as a payroll
				// clerk prices it (a half day is half the rounded rate, to the minor unit)
				const unpaidOn = new Map<string, number>();
				for (const slot of slots)
					unpaidOn.set(
						slot.date,
						(unpaidOn.get(slot.date) ?? 0) + (1 - shareOf(item.row, item.entry, slot)) / 2
					);
				// Sum unpaid share by calendar month and unit rate before rounding so two half-days in the same month
				// equal one full day without double-rounding each half-day separately.
				const unpaidByUnit = new Map<string, { unit: number; share: number }>();
				for (const [date, share] of unpaidOn) {
					const unit = perDay(rateOn(date));
					const key = `${date.slice(0, 7)}:${String(unit)}`;
					const existing = unpaidByUnit.get(key);
					if (existing === undefined) unpaidByUnit.set(key, { unit, share });
					else existing.share += share;
				}
				const rawUnpaidAmount = [...unpaidByUnit.values()].reduce(
					(total, { unit, share }) => total + perDay(Number((share * unit).toFixed(10))),
					0
				);
				// no-pay days take what the basic still holds, never more; a full-period unpaid month clears remaining basic
				const room = Math.max(0, standing());
				const unpaidAmount =
					raw === lastCurrentUnpaidLeave
						? Math.max(0, room - preservedHolidayPay)
						: rawUnpaidAmount;
				if (unpaidAmount > 0 && room > 0)
					subtotalLines.push(
						line({
							code: catalogCode,
							label: catalogCode,
							subtotal: code,
							amount: round(rounding, Math.min(unpaidAmount, room)),
							direction: 'DEDUCT',
							party: 'EMPLOYEE',
							incurred_on: entry.incurred_on ?? coverage.to,
							coverage,
							source: entry.id,
							model: 'leave_catalog_entry',
							quantity: slots.length / 2,
							unit: 'DAY'
						})
					);
				return;
			}
			// a dated entry is priced on the terms in force on its date, what an exit settles on those of its last day
			const held = heldOn(entry.incurred_on);
			const { working_days, month_wage, day_rate, hour_rate } =
				held === undefined ? basis : payBasis({ ...input, employment: held }, coverage);
			const context = {
				...base(previousValue + computed, item.row.lookup),
				working_days,
				month_wage,
				day_rate,
				hour_rate,
				subject: subjectOn(entry.incurred_on),
				entry,
				subtotals: subtotalsSnapshot
			};
			const takeBack = item.family === 'leave_catalog' && item.entry.take_back === true;
			if (
				!takeBack &&
				!eligible(item.row.eligibility, context, `${catalogCode}.eligibility`, roots[item.family])
			)
				return;
			// a cash-out takes no day off and pays its row's payout
			const field = item.family === 'leave_catalog' ? 'payout' : 'conversion';
			const value = evaluateNumber(
				item.family === 'leave_catalog' ? item.row.payout : item.row.conversion,
				context,
				`${catalogCode}.${field}`,
				roots[item.family]
			);
			// only adhoc states a direction and a party; a quantity below zero flips its line
			// leave taken beyond what the last day earned is taken back at the row's own payout
			const net =
				(item.family === 'adhoc_catalog' && item.row.direction === 'DEDUCT') || takeBack
					? -value
					: value;
			const paid = round(rounding, Math.abs(net));
			if (paid === 0) return;
			if (item.family === 'leave_catalog') encashment += net;
			if (item.family === 'adhoc_catalog')
				for (const account of item.row.lookup?.accounts ?? [])
					if (
						account.account === 'statutory' &&
						account.measure === 'paid' &&
						account.period === undefined
					) {
						const [scheme = '', side = ''] = account.code.split('.');
						const sign = (account.operation === 'DEDUCT' ? -1 : 1) * (value < 0 ? -1 : 1);
						const held = (posted[scheme] ??= {});
						held[side] = (held[side] ?? 0) + sign * paid;
					}
			const unit = UNITS.find((one) => one === entry.unit);
			subtotalLines.push(
				line({
					code: catalogCode,
					label: catalogCode,
					subtotal: code,
					amount: paid,
					direction: net < 0 ? 'DEDUCT' : 'ADD',
					party:
						item.family === 'adhoc_catalog' && item.row.party === 'EMPLOYER'
							? 'EMPLOYER'
							: 'EMPLOYEE',
					incurred_on: entry.incurred_on ?? coverage.to,
					coverage,
					source: entry.id,
					model: `${item.family}_entry`,
					quantity: entry.quantity,
					unit
				})
			);
		};
		// an entry is priced under the law of the month that takes it: where that law holds no such row the run stops
		for (const { raw, entry } of leaveEntries)
			price(
				{
					family: 'leave_catalog',
					row: named(
						leaveRows,
						entry.catalog_code,
						'entry',
						entry.incurred_on ?? entry.days?.[0]?.date
					),
					entry
				},
				raw
			);
		for (const entry of input.entries.claim_catalog_entry)
			price({
				family: 'claim_catalog',
				row: named(law.claim, entry.catalog_code, 'entry', entry.incurred_on),
				entry
			});
		for (const entry of input.entries.adhoc_catalog_entry)
			price({
				family: 'adhoc_catalog',
				row: named(law.adhoc, entry.catalog_code, 'entry', entry.incurred_on),
				entry
			});

		if (
			code === 'PAID_BASIC' &&
			!offCycle &&
			input.employee.dock_undertime === true &&
			salary !== undefined &&
			salary.amount > 0
		) {
			const fallbackNormalHours = rateOf(input).hoursPerDay;
			let totalUndertimeMinutes = 0;
			let rawUndertime = 0;
			for (const day of input.work.days) {
				const mins = day.undertime_minutes ?? 0;
				if (!(mins > 0)) continue;
				const agreed = termsOn(day.date)?.normal_hours_per_day;
				const normalHours = agreed !== undefined && agreed > 0 ? agreed : fallbackNormalHours;
				const denomMinutes = Math.max(day.scheduled_shift_minutes ?? 0, normalHours * 60);
				if (!(denomMinutes > 0)) continue;
				totalUndertimeMinutes += mins;
				rawUndertime += (rateOn(day.date) / denomMinutes) * mins;
			}
			const undertimeAmount = floorMinor(rounding, rawUndertime);
			const docked = round(rounding, Math.min(undertimeAmount, Math.max(0, standing())));
			if (docked > 0)
				subtotalLines.push(
					line({
						code: 'UNDERTIME',
						label: 'Undertime',
						subtotal: code,
						amount: docked,
						direction: 'DEDUCT',
						party: 'EMPLOYEE',
						incurred_on: coverage.to,
						coverage,
						source: 'UNDERTIME',
						model: 'roster_entry',
						quantity: Math.round((totalUndertimeMinutes / 60) * 10000) / 10000,
						unit: 'HOUR'
					})
				);
		}

		for (const repayment of openRepayments) {
			const loan = loansById?.get(repayment.loan_id);
			if (loan === undefined) continue;
			const catalog = named(
				law.loan,
				loan.catalog_code,
				'instalment',
				repayment.paid_on ?? coverage.to
			);
			if (catalog.subtotal !== code) continue;
			const value = amount(repayment.amount, 'repayment.amount');
			if (value === 0) continue;
			subtotalLines.push(
				line({
					code: catalog.code,
					label: catalog.code,
					subtotal: code,
					amount: round(rounding, value),
					direction: 'DEDUCT',
					party: 'EMPLOYEE',
					incurred_on: repayment.paid_on ?? coverage.to,
					coverage,
					source: repayment.id,
					model: 'loan_catalog_entry_repayment',
					quantity: value,
					unit: 'MONEY'
				})
			);
		}

		const value = round(rounding, standing());
		values.set(code, value);
		subtotalsObj[code] = value;
		results.push({ code, name: subtotal.name, value });
		lines.push(...subtotalLines);
	}

	// Back-pay lines from later-signed terms preserve each item's own catalogue code, source and subtotal (or post at the
	// law's declared back-pay subtotal, e.g. ADDITIONAL_WAGES where all prior-month arrears are additional wages).
	const backPaySetting = settings.conversions?.back_pay;
	const backPayFloor = typeof backPaySetting === 'string' ? (places.get(backPaySetting) ?? -1) : -1;
	const backPayBySubtotal = new Map<string, number>();
	for (const bp of input.back_pay) {
		const own = places.get(bp.subtotal);
		const target =
			backPayFloor >= 0 && (own === undefined || own < backPayFloor)
				? chain[backPayFloor]
				: own === undefined
					? baseSubtotal
					: chain[own];
		if (target === undefined) continue;
		const amt = round(rounding, bp.amount);
		if (amt === 0) continue;
		lines.push(
			line({
				code: bp.code,
				label: bp.label,
				subtotal: target.code,
				amount: amt,
				direction: bp.direction,
				party: bp.party,
				incurred_on: coverage.to,
				coverage,
				source: bp.code,
				model: bp.source,
				back_pay_period: bp.back_pay_period
			})
		);
		if (bp.party === 'EMPLOYEE')
			backPayBySubtotal.set(
				target.code,
				round(rounding, (backPayBySubtotal.get(target.code) ?? 0) + signed(bp.direction, amt))
			);
	}
	let backPaySoFar = 0;
	const backPayAt = new Map<string, number>();
	for (const r of results) {
		backPaySoFar = round(rounding, backPaySoFar + (backPayBySubtotal.get(r.code) ?? 0));
		backPayAt.set(r.code, backPaySoFar);
		if (backPaySoFar !== 0) {
			const next = round(rounding, r.value + backPaySoFar);
			values.set(r.code, next);
			subtotalsObj[r.code] = next;
			r.value = next;
		}
	}
	const backPayContext = Object.fromEntries(backPayAt);

	const statutory: StatutoryResult[] = [];
	const statutoryValues: Record<string, { employee: number; employer: number }> = {};
	// pay handed over enters the chain where it was earned: its checkpoint and every one after it
	let handedSoFar = 0;
	const handedOver: Record<string, number> = {};
	for (const r of results) {
		handedSoFar += input.wages?.paid[r.code] ?? 0;
		handedOver[r.code] = round(rounding, (input.wages?.own === false ? 0 : r.value) + handedSoFar);
	}
	let overtimeTotal = 0;
	for (const row of lines)
		if (row.source_id.model === 'overtime_catalog')
			overtimeTotal += signed(row.direction, row.amount);
	const statutoryRoots = programOf('statutory_contribution_catalog')?.roots;
	const statutoryPaid = isJsonObject(balance.statutory_contribution)
		? balance.statutory_contribution
		: {};
	for (const scheme of law.schemes) {
		const { code } = scheme;
		if (scheme.subtotal === undefined || !places.has(scheme.subtotal))
			throw new LawInvalid({ message: `${code}: its subtotal is not in this law.` });
		const wages = scheme.assessed === 'PAID' ? handedOver : subtotalsObj;
		const context = {
			...base(wages[scheme.subtotal] ?? 0, scheme.lookup),
			subtotals: wages,
			back_pay: backPayContext,
			statutory: statutoryValues,
			posted,
			encashment,
			overtime: overtimeTotal
		};
		if (!eligible(scheme.eligibility, context, `${code}.eligibility`, statutoryRoots)) continue;
		const owed = evaluateNumber(
			scheme.employee_amount,
			context,
			`${code}.employee_amount`,
			statutoryRoots
		);
		// below zero a row refunds on this run where its statute has the employer repay; otherwise it stops at zero and carries
		const refunds = scheme.lookup?.below_zero === 'REFUND';
		const employee =
			refunds && owed < 0 ? -round(rounding, -owed) : round(rounding, Math.max(0, owed));
		// the employer's share settles as the employee's does: a row that refunds gives back what an earlier run overcharged
		const employerOwed = evaluateNumber(
			scheme.employer_amount,
			context,
			`${code}.employer_amount`,
			statutoryRoots
		);
		const employerShare =
			refunds && employerOwed < 0
				? -round(rounding, -employerOwed)
				: round(rounding, Math.max(0, employerOwed));
		statutoryValues[code] = { employee, employer: employerShare };
		const employeeYtd = Number(statutoryPaid[`${code}.employee`] ?? 0) + employee;
		const employerYtd = Number(statutoryPaid[`${code}.employer`] ?? 0) + employerShare;
		statutory.push({
			code,
			kind: scheme.kind ?? 'CONTRIBUTION',
			employee,
			employer: employerShare,
			employee_ytd: employeeYtd,
			employer_ytd: employerYtd
		});
		if (employee !== 0)
			lines.push(
				line({
					code,
					label: code,
					subtotal: scheme.subtotal,
					amount: Math.abs(employee),
					direction: employee > 0 ? 'DEDUCT' : 'ADD',
					party: 'EMPLOYEE',
					incurred_on: coverage.to,
					coverage,
					source: code,
					model: 'statutory_contribution_catalog'
				})
			);
		const employerTarget = scheme.employer_cost_subtotal;
		if (employerTarget !== undefined && places.has(employerTarget) && employerShare !== 0)
			lines.push(
				line({
					code: `${code}_EMPLOYER`,
					label: `${code} (employer)`,
					subtotal: employerTarget,
					amount: Math.abs(employerShare),
					direction: employerShare > 0 ? 'ADD' : 'DEDUCT',
					party: 'EMPLOYER',
					incurred_on: coverage.to,
					coverage,
					source: code,
					model: 'statutory_contribution_catalog'
				})
			);
	}
	// Statutory lines are producers too: the checkpoints add them up. Nothing is evaluated twice.
	const finalValues = new Map<string, number>();
	const finalResults: SubtotalResult[] = [];
	const linesBy = Map.groupBy(
		lines.filter(
			(l) =>
				l.party === 'EMPLOYEE' &&
				!(l.source_id.model === 'employment' && l.back_pay_period === undefined)
		),
		(l) => l.subtotal
	);
	for (const subtotal of chain) {
		const { code } = subtotal;
		const previousValue =
			subtotal.previous === undefined ? 0 : (finalValues.get(subtotal.previous) ?? 0);
		const value = round(
			rounding,
			previousValue +
				(computedBy.get(code) ?? 0) +
				(linesBy.get(code) ?? []).reduce((total, l) => total + signed(l.direction, l.amount), 0)
		);
		finalValues.set(code, value);
		finalResults.push({ code, name: subtotal.name, value });
	}
	results.splice(0, results.length, ...finalResults);
	const net = results.at(-1)?.value ?? 0;
	const employerCost = lines
		.filter((l) => l.party === 'EMPLOYER')
		.reduce((total, l) => total + signed(l.direction, l.amount), 0);
	return {
		lines,
		subtotals: results,
		statutory,
		time_off: timeOffOf(input, leaveCatalog, person),
		net_pay: net,
		employer_cost: employerCost
	};
}

/**
 * The overtime a run's days took as time off (`time_off_hours`), owed by the hour on the one leave row of the law that
 * takes it (`overtime_as_time_off`), an hour-unit row (`unit: 'HOUR'`).
 */
const timeOffOf = (
	input: PayrollInput,
	leaveCatalog: readonly LeaveRow[],
	person: Parameters<typeof periodOn>[1]
): readonly TimeOff[] => {
	const owed =
		input.run.kind === 'OFF_CYCLE'
			? []
			: input.work.days.flatMap(({ date, time_off_hours: hours = 0 }) =>
					hours > 0 ? [{ date, hours }] : []
				);
	if (owed.length === 0) return [];
	const [taker, ...more] = leaveCatalog.filter((row) => row.lookup?.overtime_as_time_off === true);
	if (taker === undefined || more.length > 0 || taker.lookup?.unit !== 'HOUR')
		throw new LawInvalid({
			message:
				'Overtime taken as time off needs one leave row of this law that takes it (overtime_as_time_off), counted in hours (unit HOUR).'
		});
	return owed.map(({ date, hours }) => ({
		code: taker.code,
		period: periodOn(lookupOf(taker), person, date),
		hours,
		on: date
	}));
};
