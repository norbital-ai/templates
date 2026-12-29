# Treasury — Domain and Calculation Reference

The terms, the product list and the rules behind every figure. [Architecture](architecture.md) explains the records and how
work moves between them.

## Terms

| Term                      | Meaning                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Facility                  | A credit line agreed with a bank: a USD limit, pricing, day basis, rounding and maximum tenor. A bank may lend through several. |
| Sub-limit                 | A cap inside a facility for one product, one supplier or both. It warns; it never adds credit.                                  |
| Letter of offer           | The bank's signed agreement, with its next review date. The document itself is the authority.                                   |
| Financing line (drawdown) | One obligation to a bank, from earmark to settlement.                                                                           |
| Earmark                   | A planned payment not yet drawn. It takes up room in planning, not at the bank.                                                 |
| USD per unit              | What one unit of a currency is worth in USD.                                                                                    |
| Tenor                     | Days from the start date to the due date.                                                                                       |
| Rate                      | The full yearly interest rate on a line (`interest_rate_pct`).                                                                  |
| Margin                    | The margin in the bank's offer (`margin_pct`), shown for comparison and never added to the rate.                                |
| Charge rate               | An agreed commission (`charge_rate_pct`) that replaces the bank's usual one.                                                    |
| Basis point               | One hundredth of a percentage point.                                                                                            |

## Products

Defined in [`src/service/products/+service.ts`](../src/service/products/+service.ts). An `lc` or `import_bill` may convert into `if` or
`if_after_lc_or_da`; a `da` or `tb` into `if_after_lc_or_da`.

| Code                      | Product                                                       | Report bucket | Consumes limit | Trade cost comparison |
| ------------------------- | ------------------------------------------------------------- | ------------- | -------------- | --------------------- |
| `lc`                      | Letter of credit (LC)                                         | `lc`          | Yes            | No (convertible)      |
| `import_bill`             | Import bill under LC                                          | `lc`          | Yes            | No (convertible)      |
| `da`                      | Documents against acceptance (DA)                             | `tb`          | Yes            | No (convertible)      |
| `dp`                      | Documents against payment (DP)                                | `tb`          | Yes            | No                    |
| `tb`                      | Term bill                                                     | `tb`          | Yes            | No (convertible)      |
| `ba`, `bad`               | Banker's acceptance; bank acceptance draft                    | `tb`          | Yes            | Yes                   |
| `if`                      | Invoice financing (IF)                                        | `borrowings`  | Yes            | Yes (`if` family)     |
| `if_after_lc_or_da`       | IF – after an LC or DA bill                                   | `borrowings`  | Yes            | Yes (`if` family)     |
| `pif`                     | Purchase invoice financing                                    | `borrowings`  | Yes            | Yes                   |
| `twc`                     | Trade working capital                                         | `borrowings`  | Yes            | Yes                   |
| `oaf`                     | Open account financing                                        | `borrowings`  | Yes            | Yes                   |
| `apf`                     | Account payable finance                                       | `borrowings`  | Yes            | Yes                   |
| `psil`, `psbl`            | Pre-shipment import loan; post-shipment buyer loan            | `borrowings`  | Yes            | Yes                   |
| `ofcl`, `mctf`            | Onshore foreign currency loan; multi-currency trade financing | `borrowings`  | Yes            | Yes                   |
| `tradepay`, `packing`     | TradePay; packing loan                                        | `borrowings`  | Yes            | Yes                   |
| `lis`                     | Loan insurance trade loan                                     | `borrowings`  | Yes            | Yes                   |
| `fbep`, `dbep`            | Foreign / domestic bills purchase                             | `borrowings`  | Yes            | No                    |
| `ecr`, `badd`             | Export credit refinancing; acceptance draft discounting       | `borrowings`  | Yes            | No                    |
| `stl`, `term`             | Short-term loan; term loan                                    | `borrowings`  | Yes            | No                    |
| `efs`, `tbl`              | Enterprise financing loan; temporary bridging loan            | `borrowings`  | Yes            | No                    |
| `ma`, `property`          | M&A loan; property loan                                       | `borrowings`  | Yes            | No                    |
| `bg`, `sg`, `awb`, `sblc` | Banker's, shipping, air waybill, and standby-LC guarantees    | `guarantee`   | Yes            | No                    |
| `card`                    | Corporate card                                                | `other`       | Yes            | No                    |
| `fx`                      | FX contract line                                              | `other`       | No             | No                    |
| `cash`                    | Paid in cash                                                  | `other`       | No             | No                    |

## Calculations

Amounts use exact decimals (`src/service/calculations/+service.ts`, `src/service/treasury/+service.ts`). A currency converts at
`amount × usd_per_unit` using `usdOn`, which selects the latest positive rate on or before the valuation date and never
falls back to future rates.

### Interest and accrual

- `interest = amount × rate % × days ÷ day basis` (360 or 365), rounded to the nearest cent or down to the cent, as the
  facility says.
- Days run from the start date to the due date; the due date does not count.
- Interest accrued to a date counts that date, and never more than the full tenor.

### Charges

A charge recorded on a line keeps the exchange rate saved with it. While a stage (drawdown or settlement) has no recorded
charge, the matching fee rules estimate it: a flat fee, or a percentage with a minimum. One recorded charge, even of zero,
ends the estimate for that stage. An agreed `charge_rate_pct` on the line replaces the commission rule.

### Room on a facility

- **Used** is the total of `applied` and `active` lines whose product uses the limit. When Overview is set to a past
  analysis date, **Used** recalculates historical lines open on that date (excluding current earmarks and lines started
  later).
- **Available** is the active limits less used. **Free after earmarks** also takes off earmarks.
- A bank is flagged at 80% used.

### Comparing banks

Costs covers USD trade products (the last column of the product list). For each active facility the calculator takes the
first rate it finds:

1. the amount-weighted rate of the last 90 days for the product (both invoice-financing products count as one);
2. that product's latest rate;
3. the 90-day weighted rate of all trade products;
4. the latest trade rate.

`All-in % a year = (interest + fees) × 100 × day basis ÷ (amount × tenor)`. A bank stays in the list, marked and ranked
below the rest, when it does not accept the supplier, has no room (a sub-limit included), does not allow the tenor, has no
past rate, or has a fee in a currency without a rate. An estimated rate is never saved as an agreed one.

Yearly charges cover lines started in twelve calendar months to date: charges as a share of the amount, × 360 ÷ average
tenor.

### Cost of funds

Over a period, each line counts for its amount × the days it was open. The monthly trend covers 24 months. The financial
year preset starts on 1 April.

### Month-end

A line is included when it started by the month-end and was not repaid by then. Its amount converts at the latest positive
rate on or before the month-end, or at the line's own rate when there is none. `total_utilised` sums every open line whose
product consumes credit limits (including `card`), and `available` is `credit_line − total_utilised`. Open month-end lines
carry their drawdown-stage charges only. The export has 19 columns and refuses imported spreadsheet summaries.

### Invoice checks

`src/service/purchasing/+service.ts` reports each difference between an invoice and its purchase order:

1. the invoice total differs from the sum of its lines;
2. the currency differs;
3. a unit price differs by more than 0.5%;
4. more than 0.001 kg over the ordered quantity has been invoiced;
5. the financing line pays another supplier, or less than has been invoiced.

## FX hedging

`src/service/fx/+service.ts` covers 11 structures: `fwd`, `trf`, `dci`, `exko`, `eko`, `eko_eki`, `enh`, `enh_spot`, `pivot`, `acc` and
`other`.

**What a fixing does.** Fixings are worked through in date order. Each leg uses the deal's `side` or, when omitted on a
multi-leg confirmation, its own `fx_fixing.side` (`buy` or `sell`). Each ends as one of eight outcomes: `exercised`,
`leveraged`, `not_exercised`, `knocked_out`, `converted`, `not_converted`, `ended` or `target_not_paid`. A continuous
knock-out, a target that is used up, or an end date ends the rest. An outcome a person set is kept. A live deal with zero
fixings remains `live`.

**Value today** takes open firm fixings at the day's official rate. A gain already fixed converts to USD at the latest rate
on or before its settlement date, and stays blank when there is none.

**The watch list** flags a deal when:

- a knock-out is within 3% or already passed;
- 75% of its target is used;
- it is out of the money;
- a dual-currency deposit is within 1% of its strike;
- its last fixing is within 30 days.

**Scenarios** play the open fixings at the current rate, at ±2%, ±4% and ±6%, at the strike, at the knock-out and at rates
you type.

**How likely** runs lazily when its tab opens and replays the pair's own daily moves 3,000 times, over the last 63 and the
last 252 business days. It leaves out moves of 10% or more and needs at least 40. Paths centre on the bank's forward rate
when there is one; an interactive local rate view tilts them (1,500 paths) without changing the saved deal. Points to weigh
compare the bad-case loss against remaining base notional in USD. The same deal always gives the same answer. These are
planning figures, not valuations.

## Attention rules

`src/service/attention/+service.ts`, evaluated against today in the workspace time zone:

| Record            | Needs attention when                                                                                                                                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Financing line    | It is `unclear` or has a discrepancy note; an earmark has passed its expected date; it is past due or due within 7 days (14 for an LC or bill); an LC expires within 14 days; it is due later than the bank finances to |
| Facility          | Its bank is 80% used or more; its review date is missing or within 60 days                                                                                                                                              |
| Purchase order    | An LC is required and none is linked; it needs financing and has none (urgent when paid on a Tuesday)                                                                                                                   |
| Financing request | A T/T is to be paid between 7 days ago and 14 days ahead; its documents could not be read, are unread, or disagree with it                                                                                              |
| Bank advice       | It could not be read, is unread, matches no line, lacks a figure, or waits for review                                                                                                                                   |
| FX deal           | It is a `draft`; a past fixing has no rate                                                                                                                                                                              |
| FX document       | It could not be read, is unread, or matches no deal                                                                                                                                                                     |
| FX proposal       | It could not be read, is unread, or has something to check                                                                                                                                                              |

One record appears once, with every reason. An unread or failed document can be read again from the list, and an order can be
earmarked there.
