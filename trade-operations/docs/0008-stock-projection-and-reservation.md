# Stock projection and reservation

How the workspace says whether each delivery will have its goods, and how a salesperson keeps goods for one. It serves
two rules:

1. **No overselling.** The same goods are never reserved twice: the workspace refuses it. A DO audited in Kingdee that
   takes them for another order is seen within 5 minutes (section 6). Every other shortage is seen with the orders it
   hits: before approval when the change is made here, within 5 minutes when it is made in Kingdee.
2. **Full flexibility.** Any order can be written and changed, and reserved goods can move between orders.

Sections 1 to 5 are the rules, told on one example. Section 6 says what a reservation stops, here and in Kingdee.
Section 7 shows that every case has an outcome, section 8 what is guaranteed, and section 9 how a breach is seen.
Sections 10 to 13 are the screens, the storage, what the books must keep true, and what is not built. The proofs are in
[`0008-proof.lean`](0008-proof.lean).

## 1. The whole system

> **Every order is accepted. The projection says whether it will have goods. A reservation keeps goods for it.**

- **The projection.** For each product the workspace adds up what Kingdee knows: stock, SOs and POs. From that it says,
  for every delivery, whether goods will be there on its date. It looks from today on. What was due before today is
  past: Kingdee's stock already holds what became of it. It is worked out again whenever any of them changes. It never
  refuses anything.
- **The reservation.** A delivery can reserve goods that are in stock now, in the region it ships from. No other order
  can reserve them until that delivery's date has passed.
- **The impact view.** Before a change is approved, the approver sees exactly which other orders it would make short.

**Two programs.** Orders are written in the workspace. Goods are received and shipped in Kingdee. That split decides
what the workspace can stop and what it can only see:

```text
        THE WORKSPACE                              KINGDEE
   orders and their changes  --- SOs and POs --->  SO rows, PO rows
   approvals                                       DOs, receipts, moves
   reservations              <-- read every 5 min  stock, by warehouse and lot
   the projection

   A change made here is checked       What is done there is seen after,
   before it happens: ENFORCED.        within 5 minutes: WARNING.
```

**Kingdee's stock is the only count of goods.** Goods have come in when a receipt is audited, and they have left when a
DO is audited. Nothing else moves the count.

A delivery gets one of three answers:

|                              | **RESERVED**                                                                                                        | **OK**                                         | **SHORT**                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------- |
| What it means                | Goods in stock in its region are reserved for it                                                                    | The projection has goods for it on its date    | The projection has not      |
| It leans on                  | Stock that is there now                                                                                             | Stock, or a PO due in time                     | Nothing                     |
| Can another order take them? | Not here: the workspace refuses a second reservation. A DO in Kingdee can, and is seen within 5 minutes (section 6) | Yes. A change approved later can make it SHORT | It has none                 |
| Who decides that             | Its salesperson                                                                                                     | The approver of that change, who sees it first | —                           |
| On the screens it reads      | Reserved                                                                                                            | Enough stock, or Enough with PO 114            | Shortage 50 MT until 25 Jan |

A product whose quantities cannot be read in one unit, or whose stock was never read, says **Cannot tell**.

**The example.** The same four orders are used all the way down. Today is 6 January. Kingdee has 100 MT of RESIN, all of
it in the East, where the four orders ship from. PO 114 brings 150 MT on 25 January.

| Order | Wants | For        |                                        |
| ----- | ----- | ---------- | -------------------------------------- |
| N     | 30 MT | 6 January  | Due today: no DO for it is audited yet |
| P     | 60 MT | 7 January  | Written today                          |
| L     | 60 MT | 20 January | Has reserved its 60 MT                 |
| Q     | 80 MT | 2 February |                                        |

This is the product's screen:

```text
  RESIN  6 January
  East        Stock 100    Reserved 60    Due today 30    Available 10

                            goods there  wanted
  day       what            by that day  so far   left   answer
  ---------------------------------------------------------------------------------
  reserved  L  60 MT  20 Jan                             RESERVED  [Give] [Release]
   6 Jan    N  30 MT  today          40      30     10   OK     stock
   7 Jan    P  60 MT                 40      90    -50   SHORT by 50 until 25 Jan
  25 Jan    PO 114  150 MT          190
   2 Feb    Q  80 MT                190     170     20   OK     PO 114
```

L has reserved 60 of the 100 MT, so 40 are there for the others. N wants 30 and gets them, and 10 are left. P wants 60
more, which makes 90 wanted, and only 40 are there until PO 114 comes: P is short by 50. Q is OK, because by 2 February
190 are there and 170 are wanted.

## 2. The projection

**What goes in.** Everything is read from Kingdee, except the reservations, which the workspace keeps.

| What                 | How it counts                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Stock                | Kingdee's figure now                                                                                                                  |
| A delivery of an SO  | What is still to ship, on its date, from today on                                                                                     |
| A PO row             | What is still to come, on its date, as it is written, from today on                                                                   |
| A DO, a receipt      | Nothing until it is audited. From then it counts on the day it is dated, and less is still to ship or to come                         |
| A reservation        | Its goods are out of the projection for everyone else                                                                                 |
| Waiting for approval | Not counted: everyone goes on counting what is approved, with a flag. Its Impact tab alone counts it, for its writer and its approver |
| Not counted          | A cancelled delivery, and every SO or PO row whose date has passed or that has no date, with what it had reserved                     |

A sale counts whether it is linked to Kingdee or not; a purchase counts once it is in Kingdee. An order only Kingdee
holds counts too (`source_stock_commitments`), and so does one archived here that Kingdee still holds open. A product's
sheet can add the draft purchases, to see what they would change.

**How it is worked out,** one product at a time (`project` in `src/service/projection/+service.ts`):

1. Take the stock, less what is reserved.
2. Put the deliveries that still want goods in one list: by date, then in the order their orders were written (the date
   on the order, then when it was first stored here, then its number).
3. Go down the list with two running totals: the goods there by that day (step 1, plus every PO due by then), and the
   goods wanted so far.
4. **Left** is the first total less the second. A delivery is **OK** when left is zero or more. Below zero it is
   **SHORT** by that much, at most by its own quantity, until the PO that brings left back to zero.

An OK row names what it leans on: stock, or a PO.

**One line, day by day.** Each product has one line of days, and each day has one figure: what is in stock at its end.
One rule gives every day of it, whatever was written, in whatever order and dated any day:

```text
  a day  =  Kingdee's stock now
            less  every audited document dated after that day
            plus  every open PO row, less every open delivery, dated from today up to that day
```

It is the same as adding up from the start: what the product opened with, and everything dated up to that day. It is
proven for any number of documents and orders ([part 5](0008-proof.lean)). From today on the figure also sets aside what is
reserved, at once and not on the day it leaves: it is the balance less what is reserved for later days. A figure can be
below zero, on a passed day too: Kingdee checks a DO against its stock now, not against the stock of the DO's date.

```text
  RESIN, in stock at the end of each day                  | today
   2 Jan   3 Jan   4 Jan   5 Jan  | 6 Jan   7 Jan ... 25 Jan ...  2 Feb
     130     130     100     100  |    10     -50        100         20
                                  |
   Kingdee's books of that day:   |  what the projection leaves:
   put right when a document      |  worked out again at every change
   is dated back                  |
```

- **Before today it is Kingdee's stock of that day, by its books.** There is nothing to project: whatever was shipped or
  received is in that figure. What was planned for a past day, and what became of it, are facts too: the Delivery plan
  shows them under that day. An order that is still not fulfilled is overdue: it stays red on its own day and is never
  carried forward to a later one.
- **The date written on a document decides its day, as in Kingdee's books.** A DO dated 3 January and audited on 5
  January left on the 3rd. Kingdee lets a document be audited days or weeks after its date, and its own month-end books
  go by that date. Counted by the day of the audit instead, many past figures would be wrong.
- **So a past day can still change.** When a DO dated 3 January is audited on 5 January, the stock of the 3rd and the
  4th goes down by it, and no day before the 3rd does. Every 5 minutes the workspace works every day that can still
  change out anew: Kingdee's stock now, less every audited document dated after the day. Whatever was added, dated back,
  undone or deleted since is in that sum by itself. Only the days that come out different are written. It is proven
  ([part 4](0008-proof.lean)).
- **How far back it can change.** Kingdee takes no document dated in a month it has closed, and it says which month it
  has open. Each read asks for that, and works out every day from the first of that month on, and never fewer than the
  last 92 days. So a day is final because Kingdee has closed its month, not because some number of days has passed
  here: a month left open for half a year is worked out for half a year, and a month that is opened again is worked out
  again. A product with no stock and no stock document in those days held nothing on them: 0.
- **Years of days cost nothing.** A product's region that holds goods has a row on the day each month opens, and after
  it a row only on a day that ended other than the day before. So any day is read from its own month alone: the last row
  of the month up to that day, and nothing held where the month has none. A page that shows September reads September's
  rows, and the read from Kingdee takes the rows of the months it works out. Neither grows with the years that are
  kept. It is proven too, and a test lives one product through twenty years of documents and checks every day of them.
- **A document can be dated ahead, too.** A DO dated 8 January and audited on 6 January lowers Kingdee's stock at once.
  Its goods stay in the 6th and the 7th and leave on the 8th, as Kingdee's books will say of those days once they have
  passed. What can still ship or be reserved goes by Kingdee's stock now, which has already let them go.
- **The day counts, not the time.** What arrives on a day can go out that day. Several orders on one day share that
  day's goods, in the order they were written: by the date on the order, then by when it was first stored here, then by
  its number, which tells apart the orders one read of Kingdee brings in together. That order only decides which of
  them is told SHORT. An order that
  must come first reserves.
- **What passes its date leaves the line.** A delivery that was not shipped wants nothing more, and a PO that did not
  come brings nothing more, until someone gives it a new date. Its salesperson or buyer is told every morning. It is not
  guessed at: it may still go, or it may be dead.
- **What has no date is not on the line.** A delivery or a PO with no date is counted on no day, today included, until
  it gets one. It is kept apart under its product, at risk, and its salesperson or buyer is told every morning.

**One list per product.** A product's stock, orders and POs are counted all regions together, because a Kingdee PO names
no warehouse and goods move between regions. So an OK row does not promise the warehouse, as it does not promise the
lot. A reservation does: section 5.

**When it is worked out again.** Every screen works it out when it is shown, from live reads. The `warnings` job works it
out whenever an input of a product changes — a delivery, a reservation or a PO row here; an audited DO, a receipt, a
move or a write-off in Kingdee — and right at midnight (`00:00` workspace time) when any planned delivery or purchase
date passes, via declarative per-record `time` triggers (no cron polling). It has no memory. It is worked out from the
inputs alone, so it cannot drift away from Kingdee, and the same inputs always give the same answers.

**How right it is.** As right as its inputs. PO dates are taken as they are written, and in practice many POs come late
or not in full. That is why each row shows what it leans on: the team can see which PO dates to keep true.

## 3. When Kingdee's data is missing

Kingdee's database requires very little. Only a stock balance must name its product, its warehouse and its lot. A
delivery date, a product, a unit, a salesperson and the SO a DO ships can all be empty there. It is the Kingdee program
that asks for them when a person types an order. The projection must not lean on that, so it has one rule:

> **A row that cannot be placed is never dropped in silence.** It is counted the cautious way, or it is listed as not
> placed. Either way it carries a flag that says why, and someone is told.

The cautious way: demand in doubt is counted early and in every place it could be, and supply in doubt is not counted.
So a doubt can cause a wrong no, and never a wrong yes. A row with no date is the one exception: there is no day to
count it on, so it is counted on none, sale or purchase, and kept apart under its product until it has one. Until then
an undated sale can take goods that others were told they had, which is why it is told every morning.

```text
  A ROW READ FROM KINGDEE
     |
     |-- product not known here ----------->  NOT PLACED: listed apart
     |-- unit cannot be read -------------->  its whole product says CANNOT TELL
     |
     |-- SO row with no delivery date ----->  counted on no day, kept apart   flag
     |-- SO that names no warehouse ------->  counted, cannot reserve         flag
     |-- SO not audited in Kingdee -------->  counted, no DO can ship it yet  flag
     |-- PO row with no date -------------->  counted on no day, kept apart   flag
     |
     v
  in the list, on its date
```

| What the projection needs          | Does Kingdee's database require it?                                   | If it is missing                                                                                                        |
| ---------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| A delivery date on an SO row       | No                                                                    | Counted on no day, today included, and it cannot reserve. Kept apart under its product. Flag: no date                   |
| A product that the workspace knows | No                                                                    | Not placed: there is no list to put it in. It is listed apart, and the administrators are told                          |
| A quantity in a unit it can read   | No                                                                    | The whole product says CANNOT TELL, and nothing more is reserved for it                                                 |
| A quantity above zero              | No                                                                    | It wants nothing, so it is not in the list                                                                              |
| A salesperson who is a member here | No                                                                    | Counted. Managers and Logistics hear of it, and nobody can reserve for it                                               |
| The warehouse an SO ships from     | Kingdee's SO has no such field. It is kept here, where it is optional | Counted for the product. It cannot reserve, and while it is due today it is counted in every region. Flag: no warehouse |
| The SO is audited in Kingdee       | No                                                                    | Counted, because it wants goods. Flag: not audited, so no DO can ship it yet                                            |
| A date on a PO row                 | No                                                                    | Counted on no day, so not as supply. Kept apart under its product. Flag to its buyer: no date                           |
| A warehouse on a PO                | No                                                                    | Nothing. This is why the projection is one list per product                                                             |
| The SO row a DO ships              | No                                                                    | Kingdee's stock is lower and no delivery is shipped. It is treated as stock that left any other way (section 9)         |
| A region for a warehouse           | No                                                                    | The warehouse is its own region                                                                                         |
| No more shipped than ordered       | No. A setting allows it                                               | Nothing is still to ship. Its salesperson and the managers are told (section 9)                                         |

**What the workspace requires of its own orders.** A delivery cannot be saved without a date, and a row cannot be saved
without a product and a quantity. The warehouse stays optional, and only reserving needs it.

## 4. The impact view

**What a change does to the list.** Take a new delivery of 60 MT:

- The rows before it do not change.
- Its own row takes its place by date, and gets its answer from what is left there.
- Every row after it has 60 less left. A row that had 60 or more left stays OK. A row that had less becomes SHORT, or
  more SHORT.
- Reserved goods are not in the list, so they are not touched.

P is such a delivery. Suppose nobody had reserved when P was written:

```text
  6 JANUARY: P IS WRITTEN, 60 MT FOR 7 JANUARY. NOBODY HAS RESERVED.

                            goods there     left     left
  day       what            by that day   before   with P   answer with P
   6 Jan    N  30 MT  today         100       70       70   OK     stock
   7 Jan    P  60 MT                100                10   OK     stock
  20 Jan    L  60 MT                100       10      -50   SHORT by 50 until 25 Jan
  25 Jan    PO 114  150 MT          250
   2 Feb    Q  80 MT                250       80       20   OK     PO 114
```

N is before P and keeps its 70. P itself has 10 left, so it is OK. L and Q each lose 60: L had only 10 left, so it is
now short by 50 until PO 114 comes. Q had 80, so it stays OK with 20.

**The Impact tab** shows this while an order is not committed yet: to whoever writes or changes it, until they save, and
to its writer and the approver while it waits for approval. Once it is approved there is nothing left to decide, and the
tab is gone: the Delivery plan and the product's sheet say how it stands. It is the last tab and read-only. Its counter
is the number of deliveries in it that are short, the order's own included, and while there is one the tab is red, so the
effect is seen without opening it. The same view stands in every Reserve and Give dialog, and on the approval of a
reservation.

A purchase order has the tab too. A purchase counts once it is in Kingdee, so its tab says what it does from then on:
the deliveries it covers, and, when it is moved later or brings less than it did, the deliveries it leaves short.

There are two worlds, and one calculation for both. **Everyone's** is what is approved. **The request's** is the same with
the one order as it was asked for, and only whoever opens that order sees it:

```text
        EVERYONE'S                                 THE REQUEST'S (its Impact tab)
        what is approved                           what is approved + this one request
  +----------------------------+            +--------------------------------------+
  | stock                100   |            | stock                          100   |
  | N, due today         -10   |   ----->   | N, asked to go from 10 to 95   -95   |
  | Available             90   |            | Available                        5   |
  +----------------------------+            +--------------------------------------+
        approved: the request's world becomes everyone's.  rejected: nobody else ever saw it.
```

It is live from the first line typed, on a new order and on an edit. It is worked out from two things: what is approved
now, and the order as it stands in the form or in its request (`orderImpactOf` in `src/service/order_impact/+service.ts`, mounted via `src/lib/order-impact.svelte.ts`). Whenever either changes (another salesperson
saves, a manager approves, Kingdee's stock moves, or a quantity is typed), it is worked out again, with nobody
refreshing. Nothing is stored, so there is nothing to bring up to date and no _As of_. What the form shows is what saving
would show, as long as nobody else saves in between; and when somebody does, the form shows that too. Part 3 of the
[proof](0008-proof.lean) says why changes may be merged into one calculation without losing any.

```text
  SO P, being written                        [ Order ]  [ Impact 1 ]

  New shortages for other deliveries: 1

  order       product  status                       status as everybody sees it now  date    balance
  --------------------------------------------------------------------------------------------------
  This order  RESIN    Enough stock                 —                                7 Jan        10
  L           RESIN    Shortage 50 MT until 25 Jan  Enough stock · 10 MT left        20 Jan      -50
  Q           RESIN    Enough with PO 114           Enough with PO 114 · 80 MT left  2 Feb        20
```

The tab is the projection worked out twice: as everybody sees it now, with this order as it is approved, and as it
becomes with the order as it stands in the form or in its request; and the rows that differ for the worse. A new order
has nothing approved yet, so its impact is everything it takes. An approved order that nobody is changing has none: it
is already part of what everybody sees. Taking less than before lists nobody. Nothing is estimated. A line of the order with no date, or whose date has passed, is counted on no day, so it touches nobody: the
tab says so, and counts it once it has a date. This order's own deliveries stand first, what is short before what is not. Then come the deliveries it makes
short, and last those it only leaves with less. What is not listed is not touched: everything before 7 January, and
everything reserved.

**Why it matters.** L is the long order, and P is written later and takes its goods. That cannot happen unseen: the tab
lists L before anyone approves P, and if the manager approves P, L's salesperson is told at once. Section 5 shows how L
rules it out.

**Who can be made short by what.** Each change can reach only the deliveries named here:

| The change                                             | Whom it can make short                        |
| ------------------------------------------------------ | --------------------------------------------- |
| A new delivery, more quantity, or a restored delivery  | Deliveries after it in the list               |
| An earlier date                                        | Deliveries between its new place and its old  |
| A later date, or another warehouse                     | Nobody else                                   |
| A date for a delivery whose date had passed, or none   | Deliveries after it: it counts like a new one |
| Reserve                                                | Deliveries before it in the list              |
| Give, to a delivery later in the list                  | Deliveries between the two                    |
| Give to an earlier one, Release, less quantity, cancel | Nobody                                        |
| A DO audited, out of the delivery's own reservation    | Nobody                                        |
| A DO audited, out of goods nobody reserved             | Deliveries before it in the list              |
| A DO audited for a delivery whose date had passed      | Anyone: its goods counted as free             |
| A PO: more, sooner, or arrived                         | Nobody                                        |
| A PO: less, later, or cancelled                        | Deliveries dated on or after its old date     |
| Goods moved between regions                            | Nobody                                        |
| A new day                                              | Only who leans on a PO that has not come      |
| Stock that leaves Kingdee's books any other way        | Anyone                                        |

A reserved delivery is in none of these rows but the last.

**Who is told.** When a change is approved, the salesperson of every delivery it made short is told at once, with the
order that takes the goods, or the PO of that product that changed. A change that comes from Kingdee is told the same
way, as Kingdee's. Only what can have made the shortage is named. When the workspace cannot tell, the notice names
nothing.

## 5. Reserving

> **Available in a region = Kingdee's stock there − what is reserved there − what is due today there and not reserved.**

A delivery reserves in the region its order ships from: any part of what it still has to ship, up to what is Available
there. So a reservation never takes goods that are not in stock in that region, goods that someone else has reserved,
or goods that today's deliveries need. POs never count. Only a sales order reserves.

- **The region** is the group of the order's warehouse, or the warehouse itself where it has no group. An order that
  names no warehouse cannot reserve until it names one.
- **Reserve** is a change to the order (`order_lines.reserved`). A salesperson's goes to a manager with the Impact tab,
  as every change does. It is checked against Available when it is saved (`checkReserve` in `src/service/reservation/io.ts`).
  That goes by Kingdee's stock as it was last read: 5 minutes ago at most when all runs well, and refused when that is
  older than **Kingdee stock counts as out of date after** (Trade configuration → Reminders, 30 minutes to start with).
  When two reach for the last goods at once, one gets them. A reservation that waits for approval keeps nobody else from
  the goods: whichever is approved first has them. At the approval it must still fit Kingdee's stock and — when the approval
  raises what is reserved in that region — Available (`reservedGone`): if stock has left or new deliveries due today
  leave Available negative, the approval is refused until the reservation is lowered or the stock holds it again.
- **Release** lets go of all or part. Only the delivery's own salesperson can. It takes effect at once, with no
  approval, because it can make nobody short.
- **Released at its date.** A reservation counts while its delivery is dated today or later. From the day after, it
  counts for nothing, and a new date does not bring it back. The projection and Available leave it out immediately, and
  declarative per-record `time` triggers (`estimated_delivery_date + 1d @ 00:00`, no cron polling) wake `warnings` at
  midnight to clear the lapsed reservation on the line and immediately notify any orders whose fulfilment status flipped.
  The delivery leaves the projection the same day (section 2).
- **Give** moves part or all of a reservation to another active, non-held sales delivery of the **same product** and
  **same warehouse region** (`regionKeyOf(warehouse)`) that still wants goods and is dated today or later — including
  **another salesperson's** order.
  - **Strict UI & API parity (exact zero-sum cap):** Both the `Give` dialog (`give_reserved`) and direct `order_lines`
    API updates (`evaluateTransferBalance` + `checkReserve`) enforce the exact same strict rule: transfer quantity must
    satisfy `0 < amount <= min(giver.reserved, recipient.open_qty - recipient.reserved)`, and any mixed drop+raise batch
    must sum to **exact zero** per `(product, regionKey)` in the finest common unit. Unbalanced batches (e.g. dropping 1
    and raising 2), cross-region transfers, cross-product transfers, transfers from a passed delivery, or transfers
    exceeding reserved or open quantity are **strictly refused** — never silently falling back to drawing from `Available`.
  - **Atomic transaction & zero approval:** Only the salesperson who owns the reserved order can start a Give. Both line
    updates commit together in one `ctx.transaction` with optimistic revision checks (`target: { id, revision }`), so a
    partial transfer can never happen. Because total reserved in the region is strictly unchanged (`delta = 0`), a balanced
    Give requires **no Commercial Manager approval** (unlike **Reserve**, which still requires manager approval for Sales,
    fresh Kingdee stock, and positive `Available`), and works even when `Available = 0` or Kingdee stock is stale.
  - **Direct cross-salesperson privacy:** `give_targets` lists eligible deliveries in the same `(product, region)` with
    only order number, batch, date, salesperson name, and open/reserved/remaining quantities — never customer name, unit
    price, totals, margins, or payment terms. When given to another salesperson, the recipient is notified immediately.
- **Ask** is a message to whoever has reserved goods of the product in that region, for a delivery dated today or
  later (`ask_for_goods`). It says how much is asked for and for which order of the asker's own, and opens the product,
  where Give and Release are. Whoever asks need not know whose the goods are, and is not told: section 10. The holder
  can hand goods straight over with **Give** (selecting the asker's order directly, no approval needed) or **Release**
  them back to Available.
- **Another warehouse.** If the order's warehouse moves to another region, what was reserved is released. The same
  change can reserve again there, within what is Available there.

**If L had reserved.** L reserves its 60 MT when it is placed, on 4 January. Nothing is reserved or due yet, so all 100 MT
are Available in the East, and it fits. Then 6 January is the picture of section 1: P is the one that is short by 50,
its Impact tab lists nobody, and L is not touched.

From there L's salesperson may still choose to help P:

```text
  P is short by 50 MT on 7 January.          P's salesperson sees this

     L      60 MT reserved    20 Jan    [Ask]


  P asks for 50 of your 60 MT.               L's salesperson sees this

     [Release 50]  [Give 50]  [No]   If you give: your 20 January delivery
                                     is SHORT by 50 until 25 Jan. Nobody else changes.
```

```text
  6 JANUARY, AFTER L GIVES P 50

                            goods there  wanted
  day       what            by that day  so far   left   answer
  reserved  P  50 MT  7 Jan                              RESERVED
  reserved  L  10 MT  20 Jan                             RESERVED
   6 Jan    N  30 MT  today          40      30     10   OK     stock
   7 Jan    P  10 MT                 40      40      0   OK     stock
  20 Jan    L  50 MT                 40      90    -50   SHORT by 50 until 25 Jan
  25 Jan    PO 114  150 MT          190
   2 Feb    Q  80 MT                190     170     20   OK     PO 114
```

**Two regions.** Suppose 30 of the 100 MT were in the North, and N ships from there. The projection does not change,
because it counts the product wherever it is. Available does:

```text
  RESIN  6 January                          East       North
  Stock                                       70          30
  Reserved                                    60           0     L
  Due today, not reserved                      0          30     N
  Available                                   10           0
```

P ships from the East and could reserve 10. Nothing can be reserved in the North: its 30 MT are what N, which is due
today, still needs.

**When goods leave.** A DO counts once it is audited. Kingdee's stock goes down in the region the goods left from, and
the delivery's reservation goes down by the same amount. A line that is closed, or wants
less, keeps no more reserved than it still has to ship. A DO that is saved and not audited reserves nothing. It does not
have to: in each region the goods that a delivery due today needs are left out of Available, so nobody else can reserve
them while the DO waits for its audit.

## 6. What a reservation stops

**Here it stops every other order. In Kingdee it stops nothing: a DO that takes reserved goods is seen within 5 minutes.**

Kingdee keeps one figure for each lot in each warehouse: what is in stock. _Reserved_ and _Available_ are figures of the
workspace, so Kingdee takes any DO its stock covers.

```text
  L has reserved 60 MT of RESIN in the East, out of 100 MT.

  IN THE WORKSPACE                    IN THE KINGDEE PROGRAM
  another order tries to reserve      the warehouse audits a DO for another
  more than the 40 MT Available       order, 70 MT
        |                                   |
        v                                   v
  REFUSED, before it happens          AUDITED. 30 MT are left and 60 MT are
                                      reserved: L's salesperson is told within
                                      5 minutes, and nothing more is reserved
                                      there until it is put right
```

**A DO audited from the workspace,** on an approved credit release, is checked first. It is refused when it would take
stock that Kingdee itself holds for another order (`t_LockStock`, which the warehouse can set by hand).

**What was set aside.** Writing each reservation into Kingdee as its own stock lock, which nobody used. A rule of the
workspace's own inside Kingdee's database, which is not changed. Holding the stock row from an open connection, which
would stop everyone, the reserved order's own DO included. Making every DO from the workspace, which would change how
the warehouse works.

So in this document **ENFORCED** means it is refused before it happens. **WARNING** means it can still happen, and is
seen after.

## 7. Every case has an outcome

**The states of a delivery.** It is always in exactly one of six (`deliveryState` in `src/service/delivery_state/+service.ts`).

| State      | What it means                                                              | Has goods reserved |
| ---------- | -------------------------------------------------------------------------- | ------------------ |
| NOT PLACED | It, or a change to it, waits for a manager's approval                      | What was approved  |
| OPEN       | Placed. The projection says OK or SHORT                                    | No                 |
| RESERVED   | Goods in stock in its region are reserved for all or part of it            | Yes                |
| PASSED     | Its date is before today and not all of it has left. Not in the projection | No                 |
| SHIPPED    | All of it has left, on audited DOs                                         | No                 |
| CANCELLED  | It is not wanted: its line or order is closed, voided or put away          | No                 |

OK and SHORT are not states. They are answers, worked out each time, and nobody can set them. The state is not stored
either: it follows from `reserved`, from what has shipped, from the date and from whether an approval holds the
delivery.

```text
  NOT PLACED
      |  approved
      v
     OPEN   --- reserves, or is given ------------------------------>   RESERVED
            <-- all released, given or shipped; its warehouse moves

  OPEN or RESERVED          --- its date passes ------------->  PASSED  --- new date -->  OPEN

  OPEN, RESERVED or PASSED  --- DOs are audited for all -->  SHIPPED

  OPEN, RESERVED or PASSED  --- cancelled -->  CANCELLED  --- restored -->  OPEN, or PASSED
```

**Every event, on every state.** A dash means there is nothing to act on.

| Event                                 | OPEN                                                                  | RESERVED                                                                                        | PASSED                                                              |
| ------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Its salesperson reserves              | RESERVED, if it fits what is Available in its region. If not, refused | More is reserved, by the same rule                                                              | Refused: give it a new date first                                   |
| Its salesperson releases              | —                                                                     | OPEN for that part                                                                              | —                                                                   |
| Its salesperson gives                 | —                                                                     | That part goes to the other delivery                                                            | —                                                                   |
| It is given goods                     | RESERVED for that part                                                | More is reserved                                                                                | Refused                                                             |
| Its date passes                       | PASSED                                                                | PASSED. What was reserved is gone                                                               | —                                                                   |
| New date, today or later              | Stays                                                                 | Stays, and is kept until the new date                                                           | OPEN. It takes its place like a new delivery, with nothing reserved |
| Its warehouse moves to another region | Stays                                                                 | OPEN. What was reserved is released                                                             | Stays                                                               |
| More quantity                         | Stays                                                                 | Stays                                                                                           | Stays                                                               |
| Less quantity                         | Stays                                                                 | Stays. What is reserved above it is released                                                    | Stays                                                               |
| Cancel                                | CANCELLED                                                             | CANCELLED, and its goods are released                                                           | CANCELLED                                                           |
| A DO is audited                       | SHIPPED if that is all of it. If not, stays                           | Its reservation goes down by what left. OPEN when none is left, SHIPPED when all of it has left | SHIPPED if that is all of it. If not, stays                         |

The other three states: NOT PLACED becomes OPEN, or RESERVED, when a manager approves it, and until then everyone
counts what was approved before it, with a flag; nothing can be started from it meanwhile. CANCELLED becomes OPEN when its salesperson restores it.
SHIPPED is the end. Its quantity cannot go below what has shipped. A DO that is saved and not audited is not an event:
Kingdee closes an order as soon as all of it is on saved DOs, and the workspace goes on counting it until they are
audited. A row or an order that is closed or voided in Kingdee is a Cancel that came from Kingdee.

**Closure.** Every box has one outcome: it happens, it is refused, or there is nothing to act on. A program tried all 13
events on all 6 states, 78 boxes, in every situation two orders can reach (126,126) and three orders (993,642), and
never met anything else.

**Past, today and the days ahead.**

| A delivery dated | In the projection                              | Reserving                                                                                        | A reservation it has  |
| ---------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------- |
| Before today     | Not counted. The stock holds what became of it | Refused. Give it a new date first                                                                | Gone                  |
| With no date     | Not counted on any day, with a flag            | Refused. Give it a date first                                                                    | Does not count        |
| Today            | Counts today                                   | Within what is Available in its region. Without one, nobody else can reserve what it needs there | Counts all day        |
| After today      | Counts on its date                             | Within what is Available in its region                                                           | Counts until its date |

A PO row dated before today is not counted either: it did not come, and nobody knows that it will.

**What this rule costs.** A DO is often audited a day or more after the date written on it. From the day after its date
such a delivery keeps nothing: the goods it is still to ship count as free, another order can reserve them, and its own
DO then takes goods that others were told they had. So a delivery that slips needs its new date on the day it slips.
That is why its salesperson hears of it every morning until it is shipped, given a new date, or closed. What it gives in
return is that dead orders no longer take goods from living ones.

**Warning or refusal.** Writing or changing an order is never refused for stock. It gets a warning: it still happens, and
someone is told (section 9). Only these are refused, and they do not happen:

| What is refused                                                                                   | What to do instead                                                                                                               |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Reserving more than is Available in the region                                                    | Reserve less, or Ask whoever has reserved goods there                                                                            |
| Reserving more than the line still has to ship, or on a purchase                                  | Reserve what is still to ship, on a sales order                                                                                  |
| Reserving for an order that names no warehouse                                                    | Name its warehouse                                                                                                               |
| Reserving for, or giving from/to, a delivery dated before today                                   | Give it a new date                                                                                                               |
| Reserving on an order Kingdee voided or closed                                                    | Nothing: it is ended                                                                                                             |
| Release or Give by anyone but the salesperson who reserved                                        | Ask whoever has reserved goods there                                                                                             |
| Give that is unbalanced, exceeds what is reserved, crosses products/regions, or hits a held order | Give an exact `0 < qty <= min(reserved, recipient rest)` within the same product and warehouse region once open approvals settle |
| Reserving while Kingdee's stock is out of date, or for a product that says CANNOT TELL            | Try again later, or have the row put right                                                                                       |
| Reserving in a region where the product is SHORT                                                  | Someone releases, or the stock is put right                                                                                      |
| Approving a reservation that Kingdee's stock no longer holds                                      | Lower the reservation first                                                                                                      |

Give offers every active, non-held sales delivery in the same product and warehouse region (including other salespeople's
orders, without exposing customer or price details) and enforces the exact same strict zero-sum cap at both the UI and
the API/model layer. Reserving in another region is a separate Reserve out of what is Available there.

**The smaller machines.** Nothing else has hidden states:

| Thing                              | Its states                                      | What moves it                                                                                                                             |
| ---------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| An order                           | WRITTEN, then IN KINGDEE, then FINISHED or VOID | A manager approves it, and it is linked. It is FINISHED when every delivery is SHIPPED or CANCELLED                                       |
| A change to an order               | SAVED, then APPROVED or REJECTED                | A manager. While it waits, everyone counts what was approved before it                                                                    |
| A PO row                           | DUE, PASSED or RECEIVED                         | Its date, and the receipt in Kingdee                                                                                                      |
| A row read from Kingdee            | PLACED, PLACED WITH A FLAG, or NOT PLACED       | What it is missing (section 3)                                                                                                            |
| The link to Kingdee                | UP or DOWN                                      | DOWN is when the stock was last read longer ago than the setting allows. The screens then show when that was, and nothing can be reserved |
| The stock of a product in a region | ENOUGH or SHORT                                 | SHORT is when Kingdee's stock there is below what is reserved there (section 9)                                                           |

The projection and an Ask have no states: one is worked out from the inputs each time, the other is a message.

## 8. What is guaranteed

**The rules, and who keeps each.**

| #   | Rule                                                                                                                                                | When it is done here                                                                                                                                                              | When it is done in Kingdee                                                                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | In every region, what is reserved is never more than Kingdee's stock there                                                                          | **ENFORCED,** by the stock as last read. A Reserve beyond Available is refused, and Give stays inside a region                                                                    | **WARNING.** A DO, a move or a write-off that takes reserved goods is seen within 5 minutes, and nothing more is reserved there until it is put right |
| 2   | A reservation is never taken from its salesperson                                                                                                   | **ENFORCED.** Nobody else has a way to release or give it                                                                                                                         | **WARNING.** Whoever closes, voids or reassigns the order in Kingdee ends it. Its salesperson is told at once                                         |
| 3   | A reservation never uses goods that a delivery due today needs in its region                                                                        | **ENFORCED.** Available leaves them out                                                                                                                                           | Cannot be done there: reservations are made only here                                                                                                 |
| 4   | No change makes another order short without someone seeing it                                                                                       | **ENFORCED.** The Impact tab lists them before the approval                                                                                                                       | **WARNING.** Their salespeople are told after, and that it came from Kingdee                                                                          |
| 5   | A delivery is in exactly one state, and the same inputs give the same answers                                                                       | **ENFORCED** by how it is built                                                                                                                                                   | —                                                                                                                                                     |
| 6   | A row that cannot be placed is never dropped in silence                                                                                             | **ENFORCED.** It is counted the cautious way or listed, with its flag                                                                                                             | —                                                                                                                                                     |
| 7   | An answer holds while the inputs hold: if POs come by their dates and nothing else changes, every RESERVED or OK delivery has its goods on its date | Nobody enforces this. It follows when the three assumptions below hold                                                                                                            |                                                                                                                                                       |
| 8   | Every day, passed, today or ahead, says what the documents and the open orders make of it, as they stood at the last read                           | **ENFORCED** for every day there is. Each read, every 5 minutes, works out anew every day of the month Kingdee has open, and never fewer than 92; an earlier day is final. Proven | It rests on the two facts about Kingdee below                                                                                                         |

**What is assumed about people.** None of the three can be enforced from here.

| #   | Assumed                                                                                                                                                        | If it is wrong                                                | How it shows                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| A   | Kingdee's stock is right: a receipt is audited when goods have come in, a DO when they leave                                                                   | Goods that are not there get reserved                         | Not seen until the stock is put right or the late DO is audited. Then the product may be SHORT: a **WARNING**                          |
| B   | The warehouse takes goods out of a region, for a delivery or for a move, only out of that delivery's own reservation or out of goods nobody has reserved there | Reserved goods leave for another order, or for another region | A **WARNING** within 5 minutes                                                                                                         |
| C   | PO dates and delivery dates are kept true                                                                                                                      | A row says OK or SHORT wrongly                                | A **WARNING** every morning for each delivery and PO whose date passed unfulfilled, or that has none. Every row shows what it leans on |

So that B is kept, the product's sheet shows the warehouse both figures for each region: what
the delivery has reserved, and Stock less Reserved.

**What rule 8 rests on.** Three facts about Kingdee:

- Kingdee's books are its stock now, less every audited document dated after the day. On a test account set this sum
  equalled Kingdee's own closed month-end books for every product and warehouse, month after month, but for rows written
  straight into the database. Counted by the day of the audit instead, many pairs differed each month.
- An audited DO or receipt marks its order as changed, so what is still to ship or to come is read again. On a test
  account set the order was marked right after nearly every one, and after the rest the document itself had been touched
  again since.
- No document is dated in a month that Kingdee has closed, and Kingdee says which month it has open (`t_SystemProfile`:
  `IC`, `CurrentYear` and `CurrentPeriod`). Each read asks, so nothing here assumes how soon a month is closed.

Anything that writes into Kingdee's database directly breaks the first fact, and the workspace cannot see that it did.

**How it was checked.**

- A program built the machine of section 7 for a product in two regions and went through every situation it can reach:
  126,126 with two orders, 993,642 with three. Rules 1, 2, 3 and 5 held in every one, for what is done here and for a
  warehouse that keeps to B. Rule 4 was checked on 25,000 random changes, by kind. For rule 7, 20,000 random books were
  played out day by day: every delivery told RESERVED or OK had its goods on its day.
- Leaving out a rule broke one of them within six steps, starting with no order placed: reserving without the check (3
  steps), checking a reservation against the whole product and not its region (3), reserving what today's deliveries
  need (3), keeping a reservation when the warehouse moves to another region (4), a reservation that outlives its date
  (5), giving across regions (6), the warehouse shipping or moving anything (6).
- Rule 8 has a machine-checked proof, for any number of documents and orders, dated, changed, voided and undone in any
  way and in any order. The workspace's pure stock, projection, past-orders, delivery-state and reservation services are
  checked directly via `bunx fuselage check` and `bunx fuselage verify` (`src/service/projection/+verify.tla.ts`,
  `src/service/projection/+risks.verify.tla.ts`, `src/service/past_orders/+verify.tla.ts`,
  `src/service/delivery_state/+verify.tla.ts`, `src/service/reservation/+verify.tla.ts`, and
  `src/service/stock_availability/+verify.tla.ts`). The proof's own definitions, run by Lean on 600 random histories,
  gave the workspace's figure on each of 27,000 days, and a test account set's year was replayed as it happened so every
  month-scoped day read matched Kingdee's books.
- Rules 1 and 3 have a machine-checked proof for any number of deliveries, region by region, and so has the heart of 4
  and 7: a new delivery or a reservation moves what is left on exactly the rows section 4 names
  ([`0008-proof.lean`](0008-proof.lean)).
- The pictures of sections 1, 4 and 5 pass as tests, row by row. 3,000 random steps against a plain count left no
  region with more reserved than it holds. 200 random commits gave the same answer in the form as on the saved order.

**What it does not promise.**

- That an OK order keeps its goods. A change approved later can make it SHORT. The approver sees it first, and a
  reservation rules it out.
- A figure from part of the rows. A read takes at most 10,000 rows of a kind. One that would need more, of the stock or
  of the open lines, shows no figure and says why, on every page, and stops the `warnings` job. And if Kingdee leaves a
  stock month open so long that its days no longer fit in one read (about half a year at today's volume), the feed
  stops and says so on the connection, instead of calling days final that are not.
- That a PO comes on its date.
- That the figures are Kingdee's of this second. Every 5 minutes one question asks Kingdee what moved, and only that is
  read, one part after another: just after an audit they can differ for a few minutes.
- That the refusal has been seen on the screen of the Kingdee program. Its code says it refuses, and its checks did refuse
  when run by hand. One person has to see it once (section 12).
- That goods on a truck are off the books. Until their DO is audited Kingdee still counts them, and so does the
  projection.
- The right lot. And for an OK row, the right warehouse: only a reservation is tied to a region.

**Full flexibility.**

| What someone wants                       | How                                                                         | Who decides                                             |
| ---------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------- |
| An order, whatever the stock             | Write it. It is never refused for stock                                     | Its salesperson, and a manager                          |
| Another date, more, less, cancel         | Change it. The Impact tab shows whom it hits                                | Its salesperson, and a manager                          |
| To be sure of the goods                  | Reserve                                                                     | Its salesperson, and a manager                          |
| To let go of goods                       | Release                                                                     | Its salesperson                                         |
| To let another order have reserved goods | Give, inside one product and warehouse region (atomic, exact zero-sum)      | The salesperson who reserved them (no manager approval) |
| Goods that someone else has reserved     | Ask, then their Release or Give                                             | The salesperson who reserved them                       |
| To act for a salesperson who is away     | Change the order's salesperson in Kingdee. The one who was replaced is told | As usual                                                |

Any way of sharing out the goods that fits Kingdee's stock can be reached. Goods nobody has reserved go to whichever
order is written, re-dated or reserved, with the approver seeing whom it hits. Reserved goods go to any other delivery
in the same region by Give: in every situation Give was refused only to a delivery dated before today, or to one that
ships from another region. And no delivery was ever stuck.

Three things are not possible here, on purpose: taking another order's reserved goods, reserving goods that are not in
stock in the order's region, and making another order short without an approver seeing it first.

## 9. Detection

What is done in Kingdee the workspace cannot stop. It sees it at its next read of Kingdee, which is
every 5 minutes for orders, audited DOs and the stock together, and tells whoever must act. They are asked about in one
question on purpose: goods that the workspace knows have left must not still count as there.

Two things tell. The `warnings` job (`src/automation/+warnings.automation.ts`, backed by `src/service/warnings/{+service.ts,io.ts}`) runs within
10 seconds of a change to an order, a reservation or Kingdee's stock, immediately at midnight (`00:00` workspace time)
when any planned delivery or purchase date rolls past via declarative `time` triggers (no cron polling), and at 08:00 for
the daily reminder digest. The models tell what Kingdee did to an order within half a minute of its read
(`src/service/order_notices/{+service.ts,io.ts}`).

Whatever is seen, the same people hear of it: the order's salesperson, or its buyer, all managers and the whole logistics
team, in the app and by email. Each run gives a person one notice of all their orders, "Orders affected: 3. Please
review.", with the orders under each reason. Only approved orders count; what waits for approval shows in live Impact.

**On a change: can it be fulfilled, yes or no.** Told once when the answer flips, either way, for every order it touches,
today's and later ones.

| What is seen                          | How                                                                                                                                 | What happens                                                                                                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A delivery becomes SHORT              | Its answer was not SHORT when it was last told                                                                                      | —                                                                                                             |
| A delivery can be fulfilled again     | It was told SHORT, or its reserved goods missing, and neither is so any more                                                        | —                                                                                                             |
| **SHORT:** reserved goods are missing | In a region, what is reserved is more than Kingdee's stock there. Checked for a product whenever its stock or a reservation changes | Nothing more can be reserved for the product in that region until someone releases, or the stock is put right |
| A DO for more than its order says     | What has shipped on a row is more than was ordered                                                                                  | Told with what is done to orders, below                                                                       |

If Kingdee's stock is right, the first check is exact: reserved goods are missing in a region if, and only if, what is
reserved there is more than Kingdee's stock there. So this one comparison sees every way reserved goods can be lost: a
DO or a move against assumption B, a write-off, a stock correction.

A DO is seen once it is audited, never while it is only saved. So the check tells after the goods are off Kingdee's
books, not before.

**Every morning, while it lasts.** The days are set in Trade configuration → Reminders.

| What is seen                      | How                                                                                                                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| A delivery is due and SHORT       | It is due within the next days (14 to start with)                                                                                                     |
| A delivery is due and has no DO   | It is due within the next days (3 to start with), its goods are there, and Kingdee has no DO for it                                                   |
| A delivery was not fulfilled      | Its date has passed and it is not shipped. Its reservation is cleared at midnight rollover (or once its approval is decided) and flagged each morning |
| A PO did not come                 | Its date has passed and it is not received in full. Who leaned on it is told at midnight rollover when it flips SHORT, and listed each morning        |
| Reserved goods are missing        | As above                                                                                                                                              |
| A row needs putting right         | Section 3: no date, no warehouse, not audited. A row that is not placed, or a product that says CANNOT TELL, goes to the administrators               |
| An invoice is unpaid past a limit | Told once as it passes each limit, and to Finance too                                                                                                 |

**Someone acted on another person's order in Kingdee.** Told to the same people as any change of an order here: an order
or a row closed or voided, with its reservation ended; and an order given another salesperson, to the one who was replaced
as well.

**The workspace itself.**

| What is seen                                     | How                                                        | What happens                                                 |
| ------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------ |
| Kingdee cannot be reached, or its stock is stale | The stock was last read longer ago than the setting allows | Every screen shows when it was read. Nothing can be reserved |

**What cannot be seen.** That Kingdee's stock is wrong, until someone counts the goods. And goods that have left, until
their DO is audited.

## 10. The screens

There is no app of its own. Three places show the projection, each for one question:

| Where                                      | The question it answers                                                                                    | Who uses it                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Operations → Warehouse → **Delivery plan** | What is the stock balance at any date, what is reserved & when does it expire, and which order ships when? | Everyone (scoped by policy; zero leak for Sales)                |
| An order's **Impact** tab                  | Before it is approved: will it have its goods, and whom does it hit?                                       | Its salesperson (zero-leak) and the approving manager           |
| A product's sheet (`StockForecastDrawer`)  | What is reserved, when does it expire, and what can be moved?                                              | Everyone. Reserve/Release/Give on own deliveries; Ask on others |

The unified **Delivery plan** overtakes the old flat Stock tab and merges **Reserved** as an interactive filter (`All stock | At risk | Reserved`). Every live `(product, warehouse)` row shows live Available, Stock, Reserved + auto-release expiry, and daily closing balances.

Nobody gets a new right. A reader sees whole only the orders they may open, through the `schedule` query; everyone
else's lines count through the `flow` query, in sums alone (section 10). The answers and the Delivery plan are for a
product over all regions, as the projection is. Stock, Reserved and Available are shown region by region: on the Stock tab, one region
at a time, and at the top of a product, all of them.

**The Delivery plan** (`src/app/logistics/warehouse/delivery-board.svelte`). One unified Virtual Warehouse board, and nothing beside it that adds
the same deliveries up a second way. Products run down, days run across, every day the same width, before today and
after it. Each cell is one product on one day: the balance that day leaves, and under it the day's orders and how the
day changed the balance.

```text
  Orders and balance by day   [At risk 2]                [Today]  [ < ]  23 Dec – 2 Feb  [ > ]

                              Kingdee's stock                              | Projection
  product                             Sun 3          Mon 4          Tue 5  |        Today 6          Thu 7          Fri 8
  -------------------------------------------------------------------------+---------------------------------------------
  RESIN                                 130            100            100  |             10            -50            -50
  01.001 · 100 MT                           _2 orders_ -30                 |    1 order -90  _1 order_ -60        1 order
  ABS                                    35             35             25  |             25             25            -15
  01.002 · 25 MT   _1 undated_                     1 order            -10  |                                _1 order_ -40

  top: the balance at the end of the day     under it: the day's orders, and how the day changed the balance
  _1 order_  red and underlined on the screen: short, or not all of it moved on its day
  _1 undated_  amber and underlined, apart from the days: orders with no date, counted on none
```

- **The top figure** is the balance at the end of that day. Before today it is Kingdee's stock, by the date on each
  document. From today on it is the projection: stock that is not reserved, with every purchase due by then, less every
  delivery due by then. Below zero the product is short by that much, and the figure is red.
- **The line under it** says how many orders the day has, in the colour of the worst of them: red and underlined, short
  or not all of it moved on its day; amber and underlined, a detail is missing; grey, done; struck through, closed
  before all of it moved. Then how the day changed the balance: before today what Kingdee moved, from today on what is
  planned to move.
- **Every row adds up.** Each day leaves what the day before left, changed by what the day moved. Before today the change
  is Kingdee's: RESIN lost 30 on the 4th, whatever was planned. From today on it is what the orders move, and a
  delivery counts only what is not reserved for it. Today also sets aside every reserved good, and takes whatever
  Kingdee moved since yesterday ended: RESIN's −90 is 60 reserved for Fri 8 and 30 going out today, so on Fri 8 that
  order moves nothing more. `bunx fuselage verify` (`src/service/projection/+verify.tla.ts`) proves balance conservation
  across days, ahead-dated moves and per-warehouse pools.
- **What was planned and what moved can differ.** RESIN's 4th had 30 to go out and 20 to come in; the 30 left and the
  20 did not come, so its 2 orders are red and the change is −30. ABS planned 10 for the 4th and they left on the 5th:
  the 4th shows the order, done, and the 5th shows the −10.
- **An open order whose date has passed** stays on its own day, red, and is never carried forward to today: RESIN's
  purchase of 20 is one of the 4th's 2 red orders, not one of today's. It moves nothing until it has a new date.
- **An open order with no date** is on no day, and in no day's balance or change, today's included, until it gets one.
  The product holds it apart: the end of the product's second line says how many such orders it has, in amber and
  underlined like a day's orders (ABS's `1 undated`), and a click there opens the product's sheet on just those. The
  line keeps its height in every row, and a product with none shows nothing there.
- **The product column** stays in place while the days scroll: the product, its code and its stock now, and its orders
  with no date. What is at risk is marked on the day it is at risk.
- **At risk** counts the products with something at risk that is the reader's to put right (below). Pressed, the board
  keeps only those. A notice's link opens it pressed.
- **The days fill the width whole**, all of one width, and a sideways scroll stops on a day. The axis opens on today,
  with up to three days before it in sight, never so many that today and the day after it are not (on a phone, today
  first), and 14 of them a scroll away. Further back or ahead is
  picked as a range of up to 92 days, or stepped with the arrows; **Today** comes back. It goes back 92 days and no
  further.
- **0 and a dash.** One of those days, with no stock record for the product in its month up to it, held nothing: 0.
  A dash means nothing is known of that day: the books were not read through it yet.
- It lists the products that something is planned for, what runs short first. The others have only their stock, which
  is in the Warehouse.

A line is **at risk** when (`risksOf` in `src/service/projection/+service.ts`):

| Risk             | When                                                                                            | What puts it right                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Shortage         | The goods will not be there on its day                                                          | Reserve, buy, or give it another date                        |
| Overdue delivery | Its date has passed and it is not fulfilled                                                     | Deliver it and audit the DO, give it a new date, or close it |
| Overdue purchase | Its date has passed and it has not arrived                                                      | Audit the receipt, give it a new date, or close it           |
| Missing details  | No date, no warehouse, not audited, a product not known here, or a quantity that cannot be read | Fill it in                                                   |

**A click on a day** opens the product on that day, with its figures over its orders. They add up the same way: the
balance before, changed by what the day moved, is the balance after (`dayFigures` in `src/service/delivery_board/+service.ts`).

| The day      | Its figures                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------ |
| Before today | Balance before, Change, Balance after (Kingdee's), Not fulfilled                                                   |
| Today        | Balance before (yesterday's), Reserved, Going out, Coming in, Balance after, Orders affected (short from today on) |
| Later        | Balance before, Going out, Coming in, Balance after, Orders affected (short from it on)                            |

Today's Going out and Coming in include what Kingdee moved since yesterday ended. On a past day each order planned for
it says whether it was fulfilled and when its goods moved. A day lists in full the orders the reader may open, past or
ahead; the rest are one line each way, for example `Other salespeople's orders: 3 orders · 2 fulfilled, 1 not
fulfilled · −40 MT` on a past day, or `Other salespeople's orders: 3 orders · −40 MT` ahead. Kingdee's stock of the day
is for everyone, and so are the day's figures and its count of orders.

**A product: where goods are managed** (`src/app/logistics/warehouse/stock-forecast-drawer.svelte`). It is the sheet
that opens from the Stock tab and the Delivery plan, in two tabs. **Outlook** has the four figures, one line for each region
the product is in, and the chart of both running totals, under one notice when goods run short: from which day, and by
how much. **Sales and purchases** has the rows by day, each with one status. A purchase that is in Kingdee and still to
come needs none; a draft one says **Draft purchase**. Rows that are not counted come first: those with no date, then
those whose date has passed (**Arrival overdue**, **Delivery overdue**), under a line that says they are left out. This
is what P's salesperson sees:

```text
  RESIN                                                     Stock read 09:12
  East        Stock 100    Reserved 60    Due today 30    Available 10

  ( chart: the goods there by each day, and the goods wanted so far )

  order      date       change   balance   status
  L          20 Jan        -60         —   Reserved                       [Ask]
  N           6 Jan        -30        10   Enough stock
  P           7 Jan        -60       -50   Shortage 50 MT until 25 Jan    [Reserve]
  PO 114     25 Jan       +150         —
  Q           2 Feb        -80        20   Enough with PO 114
```

- A row of one's own has **Reserve**, or **Release** and **Give**. A row of goods that someone else has reserved in the
  same region, their order or the line of other people's orders, has **Ask**. The buttons show on the row under the pointer; a tap picks the row, and they stand at the foot of
  the sheet. No column is kept for them.
- Each button shows the same Impact view before it is sent (with a scrollable list when many deliveries are hit),
  wherever the change starts.
- Picking a day on the chart shows that day's rows, and the horizon picker (`14 / 30 / 60 days / All`) lets you view all
  future deliveries regardless of how far ahead they sit.

**On a phone.** The same board: it keeps its product column and shows a few days at a time, with one past day in
sight; the others are a swipe away. A product is the same two tabs.

**What a salesperson sees of other people's orders.** The answer is only right if every order is counted, so the
calculation always runs over all of them, for everyone, and every balance, change and count of orders on the board is
the same whoever reads it. What is shown of an order the reader may not open is less: how many orders, how much they
move, which way, on which day, and how they stand, together, as one line of the day: `Other salespeople's orders`, or
`Purchase orders` to a salesperson. Never its number, salesperson, customer, price, total, terms or notes, and nothing
of it opens. A salesperson opens their own; a manager, their team's and every team's under it, and every purchase.

How it is kept so (`othersRead` in `src/service/stock_availability/+service.ts`, `pastOthersRead` in `src/service/past_orders/+service.ts`):

- The `schedule` query, which the pages read lines through, holds only the orders the reader may open: the policy
  that grants it scopes it as it scopes the orders.
- Every other line is read through the `flow` query, which holds only the product, the unit, the quantities, the
  direction, the warehouse, the dates and how a line stands; and only in sums (`aggregate`), bucketed by those and by
  when the line was placed, which is what decides who is short first on a shared day. So no order id, number, owner,
  customer or price reaches the reader.
- The sums count every line, the reader's own too, so that whoever holds more than one policy counts nothing twice:
  what a page reads whole is taken back out of them, and what is left is others'. The two reads are live: a moment
  apart, a bucket the whole read already emptied is gone.

So a salesperson reserves, buys or moves a date knowing what everyone else's orders take, and asks for reserved goods
without knowing whose they are.

## 11. Keeping it, and working it out again

**A list, not a graph.** Every delivery of a product draws on the same goods. So a row depends on the rows before it in
the list, and on nothing else: one straight line per product. A graph of which order depends on which would only be that
line drawn again, so none is kept and none is walked. "Downstream" of a row is simply the rows after it. Products do not
touch each other: an order for three products has a row in three lists. A graph would be needed only if goods were tied
order to order, this PO for that SO. The one tie here is the reservation, and reserved goods are out of the list.

**What is kept.** Two small things, and nothing else:

| What                                  | Where                                                                                                                                    | What it holds                                                                                                                                                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reserved`                            | On each sales order line (`order_lines`)                                                                                                 | How much is reserved for the delivery, in the region of its order's warehouse. Reserve, Release and Give change it, and so does an audited DO                                                          |
| The stock of each day that has passed | `stock_balance_history`, one row for each product and region on the day a month opens with goods held, and on each day the stock changed | What Kingdee's books say was in stock at the end of that day. A document dated back puts its rows right. A day without a row ended as the one before it in its month; a month without one held nothing |

The second is the past half of the line of section 2 (`src/integration/kingdee/stock-days.ts`). It is read every 5
minutes, in one question to Kingdee: which stock month it has open, the stock, and what the documents dated from the
first of that month on moved (or from 92 days back, if that is earlier), added up there.
Kingdee's database compares the answer with the last one and sends it only when it differs, when a day has ended, or
when a product or a warehouse has come or moved here. The two belong to one moment: if anything was being written in
Kingdee meanwhile, it is asked again. A page shows a day once a read made after its end has completed. The other half,
from today on, is not kept, but for documents dated ahead: each has a row on its day and on the day before, which tell the
pages (`daysAheadRead`) what Kingdee's stock has let go of early.

No answer is kept. An answer stored on the row would be a second copy of the truth: every write to an order row is also
sent on to Kingdee's sync and gives the row a new version, so a stored answer would re-read the Kingdee order each time
the projection moved and could make an order form that someone has open fail to save. Every screen works the answer out
when it is shown. What was last told is kept in `check_alerts`, so nobody is told the same thing twice.

The running totals are not kept either. The inputs are the rows there are already: order rows, PO rows and Kingdee's
stock.

**How one change is handled.**

1. An approved order, edit, reservation, PO row or Kingdee stock figure changes.
2. The `warnings` job, which runs on those changes, waits 10 seconds, so that what belongs together is looked at once,
   and reads the approved open rows of every product (`as_of: 'approved'`).
3. For each product it leaves out the rows dated before today and those with no date, sorts the rest by day, and goes
   down them once with the two running totals of section 2. What is kept in memory of that walk is one step for each
   day on which something moves; any day asked for is looked up there.
4. It tells of the orders whose answer flipped, one notice a person, and remembers what it told.

The Impact tab does step 3 twice in memory for the order's own products, with the order as it is approved and as it
stands now, and shows the rows that differ for the worse (for a purchase, also those it covers). It writes nothing. Where saving lets go of what a line
reserves (the order moves to another region, or a delivery whose date has passed is given a new one), the tab counts
the line without its reservation, as the saved order will.

**Why this, and nothing cleverer.** The work is small. A product has a handful of open rows, and a few dozen at most.
Working one product out twice takes a few millionths of a second. A book of a few hundred open rows over about a hundred
products is worked out whole in milliseconds, and one order in under a millisecond. A structure that updates itself
change by change would save nothing here, and it would be a second copy of the truth that can go wrong. Working a
product out afresh cannot disagree with its inputs. The cost grows with the open rows only, never with the length of the
history. That is why the job takes every product each time, and nobody has to say which ones a change touched.

## 12. What the books must keep true

1. **Kingdee should refuse DOs above the ordered quantity.** A setting allows them; until it is changed, each one is
   told.
2. **What slips gets a new date the same day.** From the day after its date a delivery keeps nothing (section 7). SOs
   that nobody collects are closed: they no longer take goods from others, but they fill the morning notices.
3. **POs that did not come get a true date.** Until then nobody can lean on them.
4. **SOs name their warehouse, and SOs typed in Kingdee are audited there.** Both are counted and flagged when they do
   not, and cannot do everything (section 3).
5. **Decide whether goods at a port or in transit count as stock.** Kingdee counts whatever its warehouses hold, and so
   does the projection.

## 13. What is not built

- A DO that names no SO row is not read one by one: it shows only as stock that left.
- A DO for a cancelled delivery is not told on its own; it shows as stock that left, and as SHORT where it takes
  reserved goods.

## Where it lives

| Part                                 | Source                                                                                                                                                                                 |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The projection and the impact        | `src/service/projection/+service.ts`, `src/service/order_impact/+service.ts`, `src/lib/order-impact.svelte.ts`                                                                         |
| Stock by product and warehouse       | `src/service/stock_availability/+service.ts`, `src/service/quantities/+service.ts` (`regionKeyOf`)                                                                                     |
| States, moves and reservation checks | `src/service/delivery_state/+service.ts`, `src/service/reservation/{+service.ts,io.ts}`, `order_lines` `+model.ts`                                                                     |
| What is at risk, and who is told     | `src/service/projection/+service.ts` (`risksOf`), `src/service/fulfillment_warnings/+service.ts`, `src/service/warnings/{+service.ts,io.ts}`, `src/automation/+warnings.automation.ts` |
| Ask and Give (cross-salesperson)     | `src/automation/+ask_for_goods.automation.ts`, `src/automation/+give_targets.automation.ts`, `src/automation/+give_reserved.automation.ts`                                             |
| Other people's orders, in sums       | `order_lines` `flow` query, `src/service/stock_availability/+service.ts`, `src/service/past_orders/+service.ts`, `src/lib/cover.ts`                                                    |
| Past days, and documents dated ahead | `src/integration/kingdee/stock-days.ts`, `stock_balance_history` `+days.sync.ts`                                                                                                       |
| Screens                              | `src/app/logistics/warehouse/`                                                                                                                                                         |
| Formal verification & proofs         | `bunx fuselage check`, `bunx fuselage verify` (`src/service/**/+verify.tla.ts`), [`0008-proof.lean`](0008-proof.lean)                                                                  |

Next: [workspace capabilities](0006-workspace-capabilities.md) · [inner mechanisms](0009-inner-mechanisms-diagrams.md)
