# Stock projection and reservation

How the workspace says whether each delivery will have its goods, and how a salesperson keeps goods for one. It serves
two rules:

1. **No overselling.** The same goods are never reserved twice: the workspace refuses it. A DO audited in Kingdee that
   takes them for another order is seen at the next read, and Kingdee is read every 5 minutes (section 6). Every other
   shortage is seen with the orders it hits: before it is saved and approved when the change is made here, at the next
   read when it is made in Kingdee.
2. **Full flexibility.** Any order can be written and changed whatever the stock, and reserved goods can move between
   orders.

**Every figure is for one product in one warehouse.** Stock, purchases, deliveries and reservations are counted
warehouse by warehouse. A surplus in one warehouse never covers a shortage in another.

Sections 1 to 5 are the rules, told on one example. Section 6 says what a reservation stops, here and in Kingdee.
Section 7 gives every state and every event, section 8 what is guaranteed and what is proven, and section 9 how a breach
is seen. Sections 10 to 13 are the screens, the storage, what the books must keep true, and the limits.

## 1. The whole system

> **Every order is accepted. The projection says whether it will have goods. A reservation keeps goods for it.**

- **The projection.** For each product in each warehouse the workspace adds up what Kingdee knows: stock, SOs and POs.
  From that it says, for every delivery, whether goods will be in its warehouse on its date. It looks from today on. What
  was due before today is past: Kingdee's stock already holds what became of it. It is worked out again whenever any of
  them changes. It never refuses anything.
- **The reservation.** A delivery can reserve goods that are in stock now, in the warehouse it ships from. No other order
  can reserve them while the reservation stands.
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
   before it happens: ENFORCED.        at the next read: WARNING.
```

**Kingdee's stock is the only count of goods.** Goods have come in when a receipt is audited, and they have left when a
DO is audited. A transfer audited in Kingdee takes them out of one warehouse and puts them in another. Nothing else moves
the count.

A delivery gets one of three answers:

|                              | **RESERVED**                                                                                                        | **OK**                                         | **SHORT**                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------- |
| What it means                | Goods in stock in its warehouse are reserved for it                                                                 | Its warehouse has goods for it on its date     | Its warehouse has not                  |
| It leans on                  | Stock that is there now                                                                                             | Stock there, or a PO due there in time         | Nothing                                |
| Can another order take them? | Not here: the workspace refuses a second reservation. A DO in Kingdee can, and is seen at the next read (section 6) | Yes. A change approved later can make it SHORT | It has none                            |
| Who decides that             | Its salesperson releases it; a manager transfers it                                                                 | The approver of that change, who sees it first | Nobody                                 |
| On the screens it reads      | Reserved                                                                                                            | Enough stock, or Enough with PO 114            | Shortage 50 MT, or with `until 25 Jan` |

A product whose quantities cannot be read in one unit, or whose stock was never read, says **Cannot tell**.

**The example.** The same four orders are used all the way down. Today is 6 January. Kingdee has 100 MT of RESIN in the
East warehouse and 200 MT in the North. The four orders ship from the East. PO 114 brings 150 MT to the East on
25 January.

| Order | Wants | For        |                                        |
| ----- | ----- | ---------- | -------------------------------------- |
| N     | 30 MT | 6 January  | Due today: no DO for it is audited yet |
| P     | 60 MT | 7 January  | Written today                          |
| L     | 60 MT | 20 January | Has reserved its 60 MT                 |
| Q     | 80 MT | 2 February |                                        |

This is RESIN in the East:

```text
  RESIN · East  6 January
  Stock 100    Reserved 60    Due today 30    Available 10

                            goods there  wanted
  day       what            by that day  so far   left   answer
  ---------------------------------------------------------------------
  reserved  L  60 MT  20 Jan                             RESERVED
   6 Jan    N  30 MT  today          40      30     10   OK     stock
   7 Jan    P  60 MT                 40      90    -50   SHORT by 50 until 25 Jan
  25 Jan    PO 114  150 MT          190
   2 Feb    Q  80 MT                190     170     20   OK     PO 114
```

L has reserved 60 of the 100 MT, so 40 are there for the others. N wants 30 and gets them, and 10 are left. P wants 60
more, which makes 90 wanted, and only 40 are there until PO 114 comes: P is short by 50. Q is OK, because by 2 February
190 are there and 170 are wanted.

The North's 200 MT change none of this. P is short by 50 although they stand there unused.

## 2. The projection

**What goes in.** Everything is read from Kingdee, except the reservations, which the workspace keeps, and the warehouse
of an order, which Kingdee has no field for.

| What                 | How it counts                                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Stock                | Kingdee's figure now, in each warehouse                                                                                                 |
| A delivery of an SO  | What is still to ship, on its date, from today on, in the warehouse of its order                                                        |
| A PO row             | What is still to come, on its date, from today on, in the warehouse of its order. It counts once the PO is in Kingdee and audited there |
| A DO, a receipt      | Nothing until it is audited. From then it counts on the day it is dated, and less is still to ship or to come                           |
| A reservation        | Its goods are out of the projection for everyone else                                                                                   |
| Waiting for approval | Not counted: everyone goes on counting what is approved. Its Impact tab alone counts it, for its writer and its approver                |
| Not counted          | A cancelled delivery, and every SO or PO row whose date has passed or that has no date, with what it had reserved                       |

A sale counts whether it is linked to Kingdee or not. An order only Kingdee holds counts too
(`source_stock_commitments`), and so does one archived here that Kingdee still holds open.

Two boxes on the stock screens change that for the reader alone: **Include unaudited / unlinked SOs** (ticked) and
**Include unaudited / unlinked POs** (not ticked). Notices, reservations and the Impact tab always go by the table.

**How it is worked out,** one product in one warehouse at a time (`project` in `src/service/projection/+service.ts`):

1. Take the warehouse's stock, less what is reserved there.
2. Put the deliveries from that warehouse that still want goods in one list: by date, then by the date on their order,
   then by when they were first stored here, then by order number.
3. Go down the list with two running totals: the goods there by that day (step 1, plus every PO due there by then), and
   the goods wanted so far.
4. **Left** is the first total less the second. A delivery is **OK** when left is zero or more. Below zero it is
   **SHORT** by that much, at most by its own quantity, until the PO that brings left back to zero.

An OK row names what it leans on: stock, or a PO.

**No warehouse, no goods.** An SO that names no warehouse draws on no stock and no PO, so each of its deliveries is SHORT
by all it wants. A PO that names none brings nothing to any warehouse. Every order written here names its warehouse; one
that came from Kingdee has none until someone chooses it on the order.

**All warehouses together.** Where a screen shows a product over all its warehouses, the figures are the sums of each
warehouse's own. The sum can be above zero while one warehouse is short, so the shortage told beside it is the earliest
of any warehouse. No answer is worked out from a sum.

**Day by day.** Each product has one line of days in each warehouse, and each day has one figure: what is in stock at its
end. One rule gives every day of it, whatever was written, in whatever order and dated any day:

```text
  a day  =  Kingdee's stock in the warehouse now
            less  every audited document dated after that day
            plus  every open PO row, less every open delivery, dated from today up to that day
```

From today on the figure also sets aside what is reserved, at once and not on the day it leaves: it is the balance less
what is reserved for later days. A figure can be below zero, on a passed day too: Kingdee checks a DO against its stock
now, not against the stock of the DO's date.

```text
  RESIN · East, in stock at the end of each day           | today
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
- **The date written on a document decides its day, as in Kingdee's books.** A DO dated 3 January and audited on
  5 January left on the 3rd. Kingdee lets a document be audited days or weeks after its date, and its own month-end books
  go by that date.
- **So a past day can still change.** When a DO dated 3 January is audited on 5 January, the stock of the 3rd and the 4th
  goes down by it, and no day before the 3rd does. Each read works every day that can still change out anew: Kingdee's
  stock now, less every audited document dated after the day. Whatever was added, dated back, undone or deleted since is
  in that sum by itself. Only the days that come out different are written.
- **How far back it can change.** Kingdee takes no document dated in a month it has closed, and it says which month it
  has open. Each read asks for that, and works out every day from the first of that month on, and never fewer than the
  last 92 days. A day is final because Kingdee has closed its month. A month that is opened again is worked out again. A
  product with no stock and no stock document in those days held nothing on them: 0.
- **Years of days cost nothing.** A product has a row for each warehouse that holds goods on the day a month opens, and
  after it a row only on a day that ended other than the day before. So any day is read from its own month alone: the
  last row of the month up to that day, and nothing held where the month has none. Neither a page nor the read from
  Kingdee grows with the years that are kept.
- **A document can be dated ahead, too.** A DO dated 8 January and audited on 6 January lowers Kingdee's stock at once.
  Its goods stay in the 6th and the 7th and leave on the 8th, as Kingdee's books will say of those days once they have
  passed. What can still ship or be reserved goes by Kingdee's stock now, which has already let them go.
- **The day counts, not the time.** What arrives on a day can go out that day. Several orders on one day share that day's
  goods in the order of step 2. That order only decides which of them is told SHORT. An order that must come first
  reserves.
- **What passes its date leaves the line.** A delivery that was not shipped wants nothing more, and a PO that did not
  come brings nothing more, until someone gives it a new date. Its salesperson or buyer is told every morning. It is not
  guessed at: it may still go, or it may be dead.
- **What has no date is not on the line.** A delivery or a PO with no date is counted on no day, today included, until it
  gets one. It is kept apart under its product, at risk, and its salesperson or buyer is told every morning.

**When it is worked out again.** Every screen works it out when it is shown, from live reads. The `warnings` job works it
out whenever an input changes (a delivery, a reservation or an order here; an audited DO, a receipt, a transfer or a
write-off in Kingdee) and at midnight (`00:00` workspace time) after any planned delivery or purchase date passes, by a
`time` trigger on that order or batch. It is worked out from the inputs alone, so the same inputs always give the same
answers.

**How right it is.** As right as its inputs. PO dates are taken as they are written, and many POs come late or not in
full. That is why each row shows what it leans on: the team can see which PO dates to keep true.

## 3. When Kingdee's data is missing

Kingdee's database requires very little. Only a stock balance must name its product, its warehouse and its lot. A
delivery date, a product, a unit, a salesperson and the SO a DO ships can all be empty there. It is the Kingdee program
that asks for them when a person types an order. The projection must not lean on that, so it has one rule:

> **A row that cannot be placed is never dropped in silence.** It is answered the cautious way, or it is listed as not
> placed.

Supply in doubt is not counted, and demand in doubt is answered SHORT. Two kinds of demand take nothing from the others
until they are put right: a delivery with no date, and one with no warehouse. Until then either can take goods that
others were told they had, which is why both are flagged and told every morning.

```text
  A ROW READ FROM KINGDEE
     |
     |-- product not known here ----------->  NOT PLACED: listed apart
     |-- unit cannot be read -------------->  its whole product says CANNOT TELL
     |
     |-- SO row with no delivery date ----->  counted on no day, kept apart    flag
     |-- SO that names no warehouse ------->  SHORT, cannot reserve            flag
     |-- SO not audited in Kingdee -------->  counted, no DO can ship it yet   flag
     |-- PO row with no date -------------->  counted on no day, kept apart    flag
     |-- PO that names no warehouse ------->  brings nothing to any warehouse  flag
     |-- PO not audited in Kingdee -------->  not counted until it is
     |
     v
  in the list of its warehouse, on its date
```

| What the projection needs          | Does Kingdee's database require it?                    | If it is missing                                                                                                |
| ---------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| A delivery date on an SO row       | No                                                     | Counted on no day, today included, and it cannot reserve. Kept apart under its product. Flag: No delivery date  |
| A product that the workspace knows | No                                                     | Not placed: there is no list to put it in. It is listed apart, and the administrators are told                  |
| A quantity in a unit it can read   | No                                                     | The whole product says CANNOT TELL, and nothing more is reserved for it. The administrators are told            |
| A quantity above zero              | No                                                     | It wants nothing, so it is not in the list                                                                      |
| A salesperson who is a member here | No                                                     | Counted. Managers and Logistics hear of it, and nobody can reserve for it                                       |
| The warehouse an SO ships from     | No: Kingdee's order has no such field. It is kept here | SHORT by all it wants, under **No warehouse**. It cannot reserve. Flag: No warehouse                            |
| The warehouse a PO comes into      | No: Kingdee's order has no such field. It is kept here | It brings nothing to any warehouse. Flag: No warehouse                                                          |
| The SO is audited in Kingdee       | No                                                     | Counted, because it wants goods. Flag: Not audited in Kingdee, so no DO can ship it yet                         |
| A date on a PO row                 | No                                                     | Counted on no day, so not as supply. Kept apart under its product, and its buyer is told                        |
| The SO row a DO ships              | No                                                     | Kingdee's stock is lower and no delivery is shipped. It is treated as stock that left any other way (section 9) |
| No more shipped than ordered       | No. A setting allows it                                | Nothing is still to ship. Its salesperson, the managers and Logistics are told                                  |

**What the workspace requires of its own orders.** An order cannot be saved without a warehouse, a batch without a date,
or a row without a product and a quantity. An order brought in from Kingdee can stand without a warehouse. It reads **Not
set in Kingdee** on the order, and choosing one puts it in that warehouse's list at once.

## 4. The impact view

**What a change does to the list.** Take a new delivery of 60 MT from the East:

- The rows before it do not change.
- Its own row takes its place by date, and gets its answer from what is left there.
- Every row after it has 60 less left. A row that had 60 or more left stays OK. A row that had less becomes SHORT, or
  more SHORT.
- Reserved goods are not in the list, so they are not touched.
- The lists of the other warehouses do not change.

P is such a delivery. Suppose nobody had reserved when P was written:

```text
  6 JANUARY: P IS WRITTEN, 60 MT FOR 7 JANUARY FROM THE EAST. NOBODY HAS RESERVED.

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
is the number of deliveries in it that are short, the order's own included, and while there is one the tab is red. The
Reserve, Release and Transfer dialogs say the same of what they would do before they are sent.

A purchase order has the tab too. A purchase counts once it is in Kingdee, so its tab says what it does from then on:
the deliveries it covers in its warehouse, and, when it is moved later or brings less than it did, the deliveries it
leaves short.

There are two worlds, and one calculation for both. **Everyone's** is what is approved. **The request's** is the same with
the one order as it was asked for, and only whoever opens that order sees it:

```text
        EVERYONE'S                                 THE REQUEST'S (its Impact tab)
        what is approved                           what is approved + this one request
  +----------------------------+            +--------------------------------------+
  | stock in the East    100   |            | stock in the East              100   |
  | N, due today         -10   |   ----->   | N, asked to go from 10 to 95   -95   |
  | Available             90   |            | Available                        5   |
  +----------------------------+            +--------------------------------------+
        approved: the request's world becomes everyone's.  rejected: nobody else ever saw it.
```

It is live from the first line typed, on a new order and on an edit. It is worked out from two things: what is approved
now, and the order as it stands in the form or in its request (`orderImpactOf` in `src/service/order_impact/+service.ts`,
mounted by `src/lib/order-impact.svelte.ts`). Whenever either changes (another salesperson saves, a manager approves,
Kingdee's stock moves, or a quantity is typed), it is worked out again, with nobody refreshing. Nothing is stored.

This is what the approving manager sees:

```text
  SO P, waiting for approval                                     [ Order ]  [ Impact 1 ]

  New shortages for other deliveries: 1 · Reduced stock cushion: 1 delivery(s)

  order       product  warehouse  status                       status as everybody sees it now  date    balance
  -------------------------------------------------------------------------------------------------------------
  This order  RESIN    East       Enough stock                 —                                7 Jan        10
  L           RESIN    East       Shortage 50 MT until 25 Jan  Enough stock · 10 MT left        20 Jan      -50
  Q           RESIN    East       Enough with PO 114           Enough with PO 114 · 80 MT left  2 Feb        20
```

The tab is the projection worked out twice: as everybody sees it now, and as it becomes with the order as it stands in
the form or in its request; and the rows that differ. A new order has nothing approved yet, so its impact is everything
it takes. An approved order that nobody is changing has none. Taking less than before lists nobody. A line of the order
with no date, or whose date has passed, is counted on no day, so it touches nobody: the tab says so, and counts it once
it has a date. This order's own deliveries stand first, what is short before what is not. Then come the deliveries it
makes short, those a purchase covers, and last those it only leaves with less. What is not listed is not touched:
everything before 7 January, everything reserved, and every other warehouse.

A manager or an administrator sees each row's order number and salesperson, can open it, and sees the deliveries that are
only left with less. Anyone else sees the orders of others as `Other salespeople's orders: 1 order`, with no number, name
or link, and only those made short or covered.

**Who can be made short by what.** Each change reaches only deliveries of the same product in the same warehouse, and of
those only the ones named here:

| The change                                             | Whom it can make short                                      |
| ------------------------------------------------------ | ----------------------------------------------------------- |
| A new delivery, more quantity, or a restored delivery  | Deliveries after it in the list                             |
| An earlier date                                        | Deliveries between its new place and its old                |
| A later date                                           | Nobody else                                                 |
| Another warehouse                                      | Deliveries after it in the warehouse it moves to            |
| A date for a delivery whose date had passed, or none   | Deliveries after it: it counts like a new one               |
| Reserve                                                | Deliveries before it in the list                            |
| Transfer, to a delivery later in the list              | Deliveries between the two                                  |
| Transfer to an earlier one, Release, less, or a cancel | Nobody else                                                 |
| A DO audited, out of the delivery's own reservation    | Nobody                                                      |
| A DO audited, out of goods nobody reserved             | Deliveries before it in the list                            |
| A DO audited for a delivery whose date had passed      | Anyone: its goods counted as free                           |
| A PO: more, sooner, or arrived                         | Nobody                                                      |
| A PO: less, later, cancelled, or to another warehouse  | Deliveries dated on or after its old date, where it was due |
| A new day                                              | Only who leans on a PO that has not come                    |
| Goods moved to another warehouse in Kingdee            | Anyone in the warehouse they left                           |
| Stock that leaves Kingdee's books any other way        | Anyone in that warehouse                                    |

A reserved delivery is in none of these rows but the last two.

**Who is told.** When a change makes a delivery short, its salesperson, the managers and Logistics are told once, whether
the change was approved here or came from Kingdee, and again once it can be fulfilled (section 9).

## 5. Reserving

> **Available in a warehouse = Kingdee's stock there − what is reserved there − what is due today there and not
> reserved.**

A delivery reserves in the warehouse its order ships from: any part of what it still has to ship, up to what is Available
there. So a reservation never takes goods that are not in stock in that warehouse, goods that someone else has reserved,
or goods that today's deliveries need. POs never count. Only a sales order reserves.

- **The warehouse** is the order's own. A warehouse's region (`group_code`) plays no part: it only keys price floors. An
  order that names no warehouse cannot reserve until it names one.
- **Reserve** is a change to the order (`order_lines.reserved`), made on the order, on the product's sheet, or with the
  lines of a new order (**Reserve from existing stock**). A salesperson's goes to a manager with the Impact tab, as every
  change does. It is checked against Available when it is saved (`checkReserve` in `src/service/reservation/io.ts`). That
  goes by Kingdee's stock as it was last read, and it is refused when that is older than **Kingdee stock counts as out of
  date after** (Config → Reminders, 30 minutes to start with). When two reach for the last goods at once, one gets them.
- **At the approval.** A reservation that waits for approval keeps nobody else from the goods: whichever is approved first
  has them. When it is approved it must still fit (`reservedGone`): what is reserved in the warehouse may not pass
  Kingdee's stock there, and where the approval raises what is reserved, Available may not be below zero. Otherwise the
  approval is refused. The manager then requests changes, and the salesperson lowers the reservation and saves again; or
  it waits until the stock holds it.
- **Release** lets go of all or part. Only the order's own salesperson can. It takes effect at once, with no approval,
  because it can make nobody else short.
- **Released at its date.** A reservation counts while its delivery is dated today or later. From the day after, it
  counts for nothing, and a new date does not bring it back. At midnight the `warnings` job clears it from the line.
- **Released without a delivery order.** At 08:00 each morning a reservation is released when its delivery is due within
  the days of **08:00 auto-release reservation (no DO)** (Config → Reminders, 1 to start with, Never turns it off) and
  Kingdee has no saved delivery order for it. The product's sheet and the Delivery plan say when each
  reservation would go. The morning alert lists those released.
- **Ended with its order.** A void, a close or an archive of the order clears what its lines had reserved. So does moving
  the order to another warehouse; the same save can reserve again there, within what is Available there.
- **Transfer** moves part or all of a reservation to another sales delivery of the **same product** in the **same
  warehouse** that still wants goods and is dated today or later.
  - **Who.** A Commercial Manager, for a reservation of their own or of anyone in their team or a team under it, and an
    administrator for any (`canManageTransfer`). The delivery that receives it can be any salesperson's. A salesperson
    cannot transfer, not even between two of their own orders (`errors.give_manager_only`). Where nothing is Available the
    form says how much is reserved and points to the order's **Internal memo**, which is never printed, to ask a manager.
  - **How much.** `0 < amount <= min(giver.reserved, recipient.open_qty - recipient.reserved)`, and what one line gives the
    other gets, to the last decimal. A change of `order_lines` that lowers one reservation and raises another is held to
    the same rule (`evaluateTransferBalance`): an unbalanced one, one across warehouses or products, or one from or to a
    passed delivery is refused. It never falls back to drawing from Available.
  - **At once.** Both lines are written in one transaction against their latest revisions, with no approval. What is
    reserved in the warehouse does not change, so it works even when Available is 0 or Kingdee's stock is out of date. The
    salesperson it came from and the one it goes to are told.
  - **The list** (`give_targets`) names each delivery that can receive it by order number, batch, date and salesperson,
    with its quantities. It shows no customer, price or terms.

**If L had reserved.** L reserves its 60 MT when it is placed, on 4 January. Nothing is reserved or due yet, so all
100 MT are Available in the East, and it fits. Then 6 January is the picture of section 1: P is the one that is short by
50, its Impact tab lists nobody, and L is not touched.

A manager may still decide that P comes first, and transfers 50 MT from L to P:

```text
  6 JANUARY, AFTER 50 MT GO FROM L TO P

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

**Two warehouses.** This is the same morning in both, before any transfer:

```text
  RESIN  6 January                          East       North
  Stock                                      100         200
  Reserved                                    60           0     L
  Due today, not reserved                     30           0     N
  Available                                   10         200
```

P ships from the East, so it can reserve 10 MT and is short by 50. To use the North's goods, either P's order names the
North as its warehouse, or the goods are moved to the East in Kingdee. In the first case P stands in the North's list
with 140 MT left and can reserve its 60 MT there. In the second the stock of both warehouses changes at the next read.

**When goods leave.** A DO counts once it is audited. Kingdee's stock goes down in the warehouse the goods left from, and
the delivery's reservation goes down by the same amount. A line that is closed, or wants less, keeps no more reserved
than it still has to ship. A DO that is saved and not audited reserves nothing. It does not have to: in each warehouse
the goods that a delivery due today needs are left out of Available, so nobody else can reserve them while the DO waits
for its audit.

## 6. What a reservation stops

**Here it stops every other order. In Kingdee it stops nothing: a DO that takes reserved goods is seen at the next
read.**

Kingdee keeps one figure for each lot in each warehouse: what is in stock. _Reserved_ and _Available_ are figures of the
workspace, so Kingdee takes any DO its stock covers.

```text
  L has reserved 60 MT of RESIN in the East, out of 100 MT.

  IN THE WORKSPACE                    IN THE KINGDEE PROGRAM
  another order tries to reserve      the warehouse audits a DO for another
  more than is Available              order, 70 MT
        |                                   |
        v                                   v
  REFUSED, before it happens          AUDITED. 30 MT are left and 60 MT are
                                      reserved: L's salesperson is told at the
                                      next read, and nothing more is reserved
                                      there until it is put right
```

**A DO audited from the workspace,** on an approved credit release, is checked first. It is refused when it would take
stock that Kingdee itself holds for another order (`t_LockStock`, which the warehouse can set by hand).

In this document **ENFORCED** means it is refused before it happens. **WARNING** means it can still happen, and is seen
after.

## 7. Every case has an outcome

**The states of a delivery.** It is always in exactly one of six (`deliveryState` in `src/service/delivery_state/+service.ts`).

| State     | What it means                                                              | Has goods reserved |
| --------- | -------------------------------------------------------------------------- | ------------------ |
| WAITING   | It, or a change to it, waits for a manager's approval                      | What was approved  |
| OPEN      | The projection says OK or SHORT                                            | No                 |
| RESERVED  | Goods in stock in its warehouse are reserved for all or part of it         | Yes                |
| PASSED    | Its date is before today and not all of it has left. Not in the projection | No                 |
| SHIPPED   | All of it has left, on audited DOs                                         | No                 |
| CANCELLED | It is not wanted: its line or order is closed, voided or put away          | No                 |

OK and SHORT are not states. They are answers, worked out each time, and nobody can set them. The state is not stored
either: it follows from `reserved`, from what has shipped, from the date and from whether an approval holds the
delivery.

```text
  WAITING
      |  approved
      v
     OPEN   --- reserves, or is transferred goods ------------------->   RESERVED
            <-- all released, transferred or shipped; its warehouse moves

  OPEN or RESERVED          --- its date passes ------------->  PASSED  --- new date -->  OPEN

  OPEN, RESERVED or PASSED  --- DOs are audited for all -->  SHIPPED

  OPEN, RESERVED or PASSED  --- cancelled -->  CANCELLED  --- restored -->  OPEN, or PASSED
```

**Every event, on every state.**

| Event                                | OPEN                                                                     | RESERVED                                                                                        | PASSED                                                              |
| ------------------------------------ | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Its salesperson reserves             | RESERVED, if it fits what is Available in its warehouse. If not, refused | More is reserved, by the same rule                                                              | Refused: give it a new date first                                   |
| Its salesperson releases             | Nothing                                                                  | OPEN for that part                                                                              | Nothing                                                             |
| A manager transfers from it          | Nothing                                                                  | That part goes to the other delivery                                                            | Refused                                                             |
| A manager transfers to it            | RESERVED for that part                                                   | More is reserved                                                                                | Refused                                                             |
| 08:00, due soon and without a DO     | Stays                                                                    | OPEN. What was reserved is released                                                             | Nothing                                                             |
| Its date passes                      | PASSED                                                                   | PASSED. What was reserved is gone                                                               | Nothing                                                             |
| New date, today or later             | Stays                                                                    | Stays, and is kept until the new date                                                           | OPEN. It takes its place like a new delivery, with nothing reserved |
| Its order moves to another warehouse | Stays, in the other list                                                 | OPEN. What was reserved is released                                                             | Stays                                                               |
| More quantity                        | Stays                                                                    | Stays                                                                                           | Stays                                                               |
| Less quantity                        | Stays                                                                    | Stays. What is reserved above it is released                                                    | Stays                                                               |
| Cancel                               | CANCELLED                                                                | CANCELLED, and its goods are released                                                           | CANCELLED                                                           |
| A DO is audited                      | SHIPPED if that is all of it. If not, stays                              | Its reservation goes down by what left. OPEN when none is left, SHIPPED when all of it has left | SHIPPED if that is all of it. If not, stays                         |

The other three states: WAITING becomes OPEN, or RESERVED, when a manager approves it. Until then everyone counts what
was approved before it, and nothing can be started from it. CANCELLED becomes OPEN when its order is restored. SHIPPED is
the end. Its quantity cannot go below what has shipped. A DO that is saved and not audited is not an event: Kingdee closes
an order as soon as all of it is on saved DOs, and the workspace goes on counting it until they are audited. A row or an
order that is closed or voided in Kingdee is a Cancel that came from Kingdee.

**Past, today and the days ahead.**

| A delivery dated | In the projection                              | Reserving                                                                                           | A reservation it has                                         |
| ---------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Before today     | Not counted. The stock holds what became of it | Refused. Give it a new date first                                                                   | Gone                                                         |
| With no date     | Not counted on any day, with a flag            | Refused. Give it a date first                                                                       | Does not count                                               |
| Today            | Counts today                                   | Within what is Available in its warehouse. Without one, nobody else can reserve what it needs there | Counts all day, unless the 08:00 release finds it with no DO |
| After today      | Counts on its date                             | Within what is Available in its warehouse                                                           | Counts until its date, or the 08:00 release before it        |

A PO row dated before today is not counted either: it did not come, and nobody knows that it will.

**What this rule costs.** A DO is often audited a day or more after the date written on it. From the day after its date
such a delivery keeps nothing: the goods it is still to ship count as free, another order can reserve them, and its own
DO then takes goods that others were told they had. So a delivery that slips needs its new date on the day it slips.
That is why its salesperson hears of it every morning until it is shipped, given a new date, or closed. What it gives in
return is that dead orders no longer take goods from living ones.

**Warning or refusal.** Writing or changing an order is never refused for stock. It gets a warning: it still happens, and
someone is told (section 9). Only these are refused, and they do not happen:

| What is refused                                                                            | What to do instead                                                                                  |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Reserving more than is Available in the warehouse                                          | Reserve less, or ask a manager for a transfer                                                       |
| Reserving more than the line still has to ship, or on a purchase                           | Reserve what is still to ship, on a sales order                                                     |
| Reserving for an order that names no warehouse                                             | Name its warehouse                                                                                  |
| Reserving for, or transferring from or to, a delivery dated before today                   | Give it a new date                                                                                  |
| Reserving on an order Kingdee voided or closed                                             | Nothing: it is ended                                                                                |
| Release by anyone but the order's salesperson                                              | Ask that salesperson, or a manager for a transfer                                                   |
| Transfer by anyone but a manager or an administrator                                       | Ask a manager                                                                                       |
| A transfer that is unbalanced, exceeds what is reserved, or crosses products or warehouses | Transfer `0 < amount <= min(reserved, what the other still wants)` within one product and warehouse |
| A transfer from or to an order that waits for approval                                     | Decide the request first                                                                            |
| Reserving while Kingdee's stock is out of date, or for a product that says CANNOT TELL     | Try again once it has been read, or have the row put right                                          |
| Reserving in a warehouse where more is reserved than there is                              | Someone releases, or the stock is put right                                                         |
| Approving a reservation that Kingdee's stock no longer holds                               | Request changes, so that the salesperson lowers it                                                  |

**The smaller machines.** Nothing else has hidden states:

| Thing                                 | Its states                                      | What moves it                                                                                                                             |
| ------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| An order                              | WRITTEN, then IN KINGDEE, then FINISHED or VOID | A manager approves it, and it is linked. It is FINISHED when every delivery is SHIPPED or CANCELLED                                       |
| A change to an order                  | SAVED, then APPROVED or REJECTED                | A manager, who can also request changes. While it waits, everyone counts what was approved before it                                      |
| A PO row                              | DUE, PASSED or RECEIVED                         | Its date, and the receipt in Kingdee                                                                                                      |
| A row read from Kingdee               | PLACED, PLACED WITH A FLAG, or NOT PLACED       | What it is missing (section 3)                                                                                                            |
| The link to Kingdee                   | UP or DOWN                                      | DOWN is when the stock was last read longer ago than the setting allows. The screens then show when that was, and nothing can be reserved |
| The stock of a product in a warehouse | ENOUGH or SHORT                                 | SHORT is when Kingdee's stock there is below what is reserved there (section 9)                                                           |

The projection has no states: it is worked out from the inputs each time.

## 8. What is guaranteed

**The rules, and who keeps each.**

| #   | Rule                                                                                                                                                | When it is done here                                                                                                                                    | When it is done in Kingdee                                                                                                                                |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | In every warehouse, what is reserved is never more than Kingdee's stock there                                                                       | **ENFORCED,** by the stock as last read. A Reserve beyond Available is refused, and a Transfer stays inside one warehouse                               | **WARNING.** A DO, a transfer or a write-off that takes reserved goods is seen at the next read, and nothing more is reserved there until it is put right |
| 2   | Nobody but a delivery's salesperson releases its reservation, and nobody but a manager transfers it                                                 | **ENFORCED.** Both salespeople are told of a transfer. A reservation also ends by rule: at its date, at 08:00 without a DO, and with its order          | **WARNING.** Whoever closes or voids the order in Kingdee ends it. Its salesperson is told                                                                |
| 3   | A reservation never uses goods that a delivery due today needs in its warehouse                                                                     | **ENFORCED.** Available leaves them out                                                                                                                 | Cannot be done there: reservations are made only here                                                                                                     |
| 4   | No change makes another order short without someone seeing it                                                                                       | **ENFORCED.** The Impact tab lists them to whoever writes the change, and to its approver                                                               | **WARNING.** Their salespeople are told after                                                                                                             |
| 5   | A surplus in one warehouse never covers a shortage in another                                                                                       | **ENFORCED** by how it is built: each warehouse is worked out from its own rows                                                                         | The same                                                                                                                                                  |
| 6   | A row that cannot be placed is never dropped in silence                                                                                             | **ENFORCED.** It is answered the cautious way or listed                                                                                                 | The same                                                                                                                                                  |
| 7   | An answer holds while the inputs hold: if POs come by their dates and nothing else changes, every RESERVED or OK delivery has its goods on its date | Nobody enforces this. It follows when the three assumptions below hold                                                                                  |                                                                                                                                                           |
| 8   | Every day, passed, today or ahead, says what the documents and the open orders make of it, as they stood at the last read                           | **ENFORCED** for every day there is. Each read works out anew every day of the month Kingdee has open, and never fewer than 92; an earlier day is final | It rests on the three facts about Kingdee below                                                                                                           |

**What is assumed about people.** None of the three can be enforced from here.

| #   | Assumed                                                                                                                                          | If it is wrong                                                   | How it shows                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| A   | Kingdee's stock is right: a receipt is audited when goods have come in, a DO when they leave                                                     | Goods that are not there get reserved                            | Not seen until the stock is put right or the late DO is audited. Then the product may be SHORT: a **WARNING**                          |
| B   | Goods leave a warehouse, for a delivery or for a transfer, only out of that delivery's own reservation or out of goods nobody has reserved there | Reserved goods leave for another order, or for another warehouse | A **WARNING** at the next read                                                                                                         |
| C   | PO dates and delivery dates are kept true                                                                                                        | A row says OK or SHORT wrongly                                   | A **WARNING** every morning for each delivery and PO whose date passed unfulfilled, or that has none. Every row shows what it leans on |

**What rule 8 rests on.** Three facts about Kingdee:

- Kingdee's books are its stock now, less every audited document dated after the day. Anything that writes rows into
  Kingdee's database directly breaks this, and the workspace cannot see that it did.
- An audited DO or receipt marks its order as changed, so what is still to ship or to come is read again.
- No document is dated in a month that Kingdee has closed, and Kingdee says which month it has open (`t_SystemProfile`:
  `IC`, `CurrentYear` and `CurrentPeriod`). Each read asks, so nothing here assumes how soon a month is closed.

**What is proven, and by what.** Two kinds of proof stand beside the code. The specifications run the workspace's own
functions through every case they name, at each `bunx fuselage verify`. The Lean file proves statements about a model of
the rules for any number of documents and orders; it does not read the code.

| Specification                                                                         | What it proves of the code                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/service/projection/+verify.tla.ts`                                               | 500 MT in another warehouse never cover a shortage in this one. A delivery with no warehouse is short by all it wants. Available is stock less reserved less due today, warehouse by warehouse. Taking a PO away never improves a delivery. A document dated ahead moves the balance on its own day. Unaudited and unlinked orders count only as their box says |
| `src/service/projection/+risks.verify.tla.ts`                                         | What is at risk, and its order: shortages, late sales, late purchases, then missing details, a PO with no warehouse among them                                                                                                                                                                                                                                  |
| `src/service/delivery_board/+verify.tla.ts`                                           | Each cell of the Delivery plan is the balance and the change of its own warehouse, and the day's figures add up                                                                                                                                                                                                                                                 |
| `src/service/reservation/+availability.verify.tla.ts`                                 | Reserving is refused late, without a warehouse, on stale stock and beyond Available; an approval is refused when the stock is gone                                                                                                                                                                                                                              |
| `src/service/reservation/+verify.tla.ts`, `+transfer_plan.verify.tla.ts`              | A transfer balances to zero inside one product and one warehouse, and every refusal of section 7 holds                                                                                                                                                                                                                                                          |
| `src/service/reservation/+actions.verify.tla.ts`, `+release.verify.tla.ts`            | Who may reserve, release and transfer; what the midnight and 08:00 releases take, and that they leave alone what waits for approval or has a DO                                                                                                                                                                                                                 |
| `src/service/order_impact/+verify.tla.ts`                                             | The Impact tab lists the deliveries a sale makes short and those a purchase covers                                                                                                                                                                                                                                                                              |
| `src/service/delivery_state/+verify.tla.ts`, `src/service/past_orders/+verify.tla.ts` | The six states and the moves each allows; what became of a past delivery                                                                                                                                                                                                                                                                                        |
| `src/service/fulfillment_warnings/+verify.tla.ts`                                     | The morning check of unfulfilled orders looks only at deliveries of the same warehouse                                                                                                                                                                                                                                                                          |

[`0008-proof.lean`](0008-proof.lean) has five parts. Parts 1, 2, 4 and 5 each speak of one list of deliveries or documents
that draws on one count of goods. That is one product in one warehouse.

- **Part 1:** a reservation within Available never passes the stock and never takes what today's deliveries need;
  transfer, release and an audited DO keep that so; and when more leaves than nobody reserved, it shows.
- **Part 2:** a new delivery or a reservation moves what is left on exactly the rows section 4 names.
- **Part 3:** the preview is what saving leaves, and changes may be merged into one calculation without losing any.
- **Part 4:** a past day, worked out from Kingdee's stock now, is what Kingdee's books say of it; a closed month is
  final; and each day is read right from the rows of its own month.
- **Part 5:** the same for every day, passed, today and ahead, after any input dated any day.

The Lean file does not state that one warehouse cannot draw on another: it never puts two lists side by side. Its one
statement about two warehouses (`regions_add_up`) only adds them up: where neither has more reserved than it holds,
neither do the two together. Rule 5 is proven by the projection's specification alone.

**What it does not promise.**

- That an OK order keeps its goods. A change approved later can make it SHORT. The approver sees it first, and a
  reservation rules it out.
- A figure from part of the rows. A read takes at most 10,000 rows of a kind. One that would need more, of the stock or
  of the open lines, shows no figure and says why, on every page, and stops the `warnings` job. And if Kingdee leaves a
  stock month open so long that its days no longer fit in one read, the feed stops and says so on the connection, instead
  of calling days final that are not.
- That a PO comes on its date.
- That the figures are Kingdee's of this second. Every 5 minutes one question asks Kingdee what moved, and only that is
  read, one part after another: just after an audit they can differ for a few minutes.
- That goods on a truck are off the books. Until their DO is audited Kingdee still counts them, and so does the
  projection.
- The right lot. A reservation is tied to a product and a warehouse, not to a lot.

**Full flexibility.**

| What someone wants                   | How                                                                         | Who decides                                               |
| ------------------------------------ | --------------------------------------------------------------------------- | --------------------------------------------------------- |
| An order, whatever the stock         | Write it. It is never refused for stock                                     | Its salesperson, and a manager                            |
| Another date, more, less, cancel     | Change it. The Impact tab shows whom it hits                                | Its salesperson, and a manager                            |
| To be sure of the goods              | Reserve                                                                     | Its salesperson, and a manager                            |
| To let go of goods                   | Release                                                                     | Its salesperson                                           |
| Goods that someone else has reserved | A Transfer, inside one product and warehouse                                | A manager over whoever reserved them, or an administrator |
| Goods in another warehouse           | Move the order to that warehouse, or the goods in Kingdee                   | Its salesperson and a manager, or the warehouse           |
| To act for a salesperson who is away | Change the order's salesperson in Kingdee. The one who was replaced is told | As usual                                                  |

Three things are not possible here, on purpose: taking another order's reserved goods without a manager, reserving goods
that are not in stock in the order's warehouse, and making another order short without an approver seeing it first.

## 9. Detection

What is done in Kingdee the workspace cannot stop. It sees it at its next read, which is every 5 minutes for orders,
audited DOs and the stock together, and tells whoever must act.

Two things tell. The `warnings` job (`src/automation/+warnings.automation.ts`, with `src/service/warnings/`) looks at the
projection: it gathers the changes of 10 seconds to an order, a reservation or Kingdee's stock into one look, looks again
at midnight (`00:00` workspace time) when a planned date has passed, and sends the morning alert at 08:00. The models tell
what was done to an order as soon as it is written (`src/service/order_notices/`).

The same people hear of it: the order's salesperson or buyer, all managers and the whole logistics team, in the app and
on the channels each has switched on. Each run gives a person one notice of all their orders, "Orders affected: 3. Please
review.", with the orders under each reason. Only approved orders count; what waits for approval shows in its Impact tab.

**On a change: can it be fulfilled, yes or no.** Told once when the answer flips, either way, for every order it touches,
today's and later ones.

| Heading                    | When                                                                                                                 | What follows                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Can no longer be fulfilled | A delivery is SHORT and was not when it was last told                                                                |                                                                                                                  |
| Can be fulfilled again     | It was told SHORT, or its reserved goods missing, and neither is so any more                                         |                                                                                                                  |
| Reserved goods missing     | What is reserved in a warehouse is more than Kingdee's stock there. Told for each delivery with goods reserved there | Nothing more can be reserved for the product in that warehouse until someone releases, or the stock is put right |

If Kingdee's stock is right, the last check is exact: reserved goods are missing in a warehouse if, and only if, what is
reserved there is more than Kingdee's stock there. So this one comparison sees every way reserved goods can be lost: a DO
or a transfer against assumption B, a write-off, a stock correction. A DO is seen once it is audited, never while it is
only saved, so it tells after the goods are off Kingdee's books.

**Every morning at 08:00, while it lasts.** The days are set in Config → Reminders.

| Heading                                            | When                                                                                                                                                                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reservations released at 08:00 (no delivery order) | The release of section 5 took them                                                                                                                                                                      |
| Unfulfilled sales orders & downstream impact       | A delivery is due within the next days (3 to start with), with whether it has a DO and which later deliveries of its warehouse are short. A late one only where shipping it now would make others short |
| Unfulfilled purchase orders & downstream impact    | A PO is due within the next days (3 to start with), with the deliveries that go short if it does not come. A late one only where it would relieve a shortage                                            |
| Due soon, short on stock                           | A delivery is SHORT and due within the next days (14 to start with)                                                                                                                                     |
| Can be fulfilled again                             | As above                                                                                                                                                                                                |
| Due soon, no delivery order                        | A delivery is due within the next days (3 to start with), its goods are there, and Kingdee has no saved DO for it                                                                                       |
| Delivery overdue                                   | Its date has passed and it is not shipped                                                                                                                                                               |
| Purchase overdue                                   | Its date has passed and it is not received in full                                                                                                                                                      |
| Reserved goods missing                             | As above                                                                                                                                                                                                |
| Details missing                                    | Section 3: no date, no warehouse, not audited. A row that is not placed, or a product that says CANNOT TELL, goes to the administrators                                                                 |
| Deposit or payment overdue, Unpaid invoices        | Money, told once as it passes each limit, and to Finance too                                                                                                                                            |

Old stock has a notice of its own, to the managers, procurement and logistics.

**What was done to an order** is told as any change of an order here: an order or a row closed or voided in Kingdee, with
its reservation ended; an order given another salesperson, to the one who was replaced as well; and a DO for more than its
order says.

**The workspace itself.** When the stock was last read longer ago than the setting allows, every screen shows when it was
read, and nothing can be reserved. The administrators are told when a feed needs attention.

**What cannot be seen.** That Kingdee's stock is wrong, until someone counts the goods. And goods that have left, until
their DO is audited.

## 10. The screens

Four places show the projection, each for one question:

| Where                                     | The question it answers                                                                                | Who uses it                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Logistics → Warehouse → **Delivery plan** | What does each warehouse hold on any day, what is reserved and until when, and which order moves when? | Everyone with the Warehouse app                                                    |
| A product's sheet, which opens from it    | What can be reserved, what is reserved, and what comes and goes?                                       | The same. Reserve and Release on one's own deliveries; Transfer for managers       |
| An order's **Impact** tab                 | Before it is approved: will it have its goods, and whom does it hit?                                   | Its writer and the approving manager                                               |
| **Sales orders**, and an order's lines    | Which orders will not have their goods?                                                                | Whoever reads the order: `Short 50 MT`, and Reserve, Release or Transfer on a line |

**The Delivery plan** (`src/app/logistics/warehouse/delivery-board.svelte`). One row for each product in each warehouse
that holds stock or has an order, and one column for each day, before today and after it. Each cell is one product in one
warehouse on one day: the balance that day leaves, and under it the day's orders and how the day changed the balance.

```text
  Delivery plan · read 09:12     [All stock v]  [All warehouses v]  [Today] [ < ] 23 Dec – 2 Feb [ > ]

                                                Kingdee's stock                    | Projection
  Product                                            Sun 3        Mon 4       Tue 5 |      Today 6        Thu 7        Fri 8
  Warehouse · available · stock · code
  -----------------------------------------------------------------------------------+---------------------------------------
  RESIN        60 MT reserved · 19 Jan · 08:00          130          100         100 |           10          -50          -50
  East · Available 10 MT · Stock 100 MT · 01.001               1 order -30           |  1 order -90 _1 order_ -60
  RESIN                                                  200          200         200 |          200          200          200
  North · Available 200 MT · Stock 200 MT · 01.001                                   |
  ABS                                     _1 undated_     35           35          25 |           25           25          -15
  East · Available 25 MT · Stock 25 MT · 01.002                1 order           -10 |                           _1 order_ -40

  top: the balance at the end of the day     under it: the day's orders, and how the day changed the balance
  _1 order_  red and underlined on the screen: short, or not all of it moved on its day
  _1 undated_  amber and underlined, apart from the days: orders with no date, counted on none
```

- **The top figure** is the balance at the end of that day. Before today it is Kingdee's stock, by the date on each
  document. From today on it is the projection: stock that is not reserved, with every purchase due there by then, less
  every delivery due from there by then. Below zero the product is short in that warehouse by that much, and the figure is
  red.
- **The line under it** says how many orders the day has, in the colour of the worst of them: red and underlined, short
  or not all of it moved on its day; amber and underlined, a detail is missing; grey, done; struck through, closed
  before all of it moved. Then how the day changed the balance: before today what Kingdee moved, from today on what is
  planned to move.
- **Every row adds up.** Each day leaves what the day before left, changed by what the day moved. From today on a delivery
  moves only what is not reserved for it. Today also sets aside every reserved good: RESIN's −90 in the East is the 60
  reserved for L on 20 January and the 30 going out today, so on 20 January L moves nothing more.
- **What was planned and what moved can differ.** ABS planned 10 for the 4th and they left on the 5th: the 4th shows the
  order, done, and the 5th shows the −10.
- **An open order whose date has passed** stays on its own day, red, and is never carried forward to today. It moves
  nothing until it has a new date.
- **An open order with no date** is on no day, and in no day's balance. The row says how many such orders it has
  (`1 undated`), and a click there opens the product's sheet on just those.
- **The row** names the product, and under it the warehouse, what is Available, the stock and the code. A badge says what
  is reserved and when the first of it would be released. An order that names no warehouse stands in a row of its own,
  **No warehouse**, with no stock.
- **The filter** keeps **All stock**, **At risk** or **Reserved**. At risk counts the rows with something at risk that is
  the reader's to put right (below); a notice's link opens the board on it. Reserved adds what is reserved in all, and how
  much of it is the reader's own to see.
- **The warehouse picker** keeps one warehouse. The export writes the rows shown, a column a day.
- **The days.** The board opens on today, with the 14 days before it a scroll away. The arrows step by the days shown, a
  range of up to 92 days can be picked, and **Today** comes back. It goes back 92 days and no further.
- **0 and a dash.** A past day with no stock record for the product in its month up to it held nothing: 0. A dash means
  nothing is known of that day: the books were not read through it yet.
- **The order of the rows:** what runs short first, then what has goods reserved or moving soonest, then the rest.

On a phone the board shows one day at a time, with a strip of days to pick from, and a list of the same rows.

A line is **at risk** when (`risksOf` in `src/service/projection/+service.ts`):

| Risk             | When                                                                                            | What puts it right                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Shortage         | The goods will not be in its warehouse on its day                                               | Reserve, buy, move goods or the order, or another date       |
| Overdue delivery | Its date has passed and it is not fulfilled                                                     | Deliver it and audit the DO, give it a new date, or close it |
| Overdue purchase | Its date has passed and it has not arrived                                                      | Audit the receipt, give it a new date, or close it           |
| Missing details  | No date, no warehouse, not audited, a product not known here, or a quantity that cannot be read | Fill it in                                                   |

**A click on a day** opens the product in that warehouse on that day, with its figures over its orders. They add up the
same way: the balance before, changed by what the day moved, is the balance after (`dayFigures` in
`src/service/delivery_board/+service.ts`).

| The day      | Its figures                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------ |
| Before today | Balance before, Change, Balance after (Kingdee's), Not fulfilled                                                   |
| Today        | Balance before (yesterday's), Reserved, Going out, Coming in, Balance after, Orders affected (short from today on) |
| Later        | Balance before, Going out, Coming in, Balance after, Orders affected (short from it on)                            |

Today's Going out and Coming in include what Kingdee moved since yesterday ended. On a past day each order planned for it
says whether it was fulfilled and when its goods moved, and the orders the reader may not open are one line each way, for
example `Other salespeople's orders: 3 orders · 2 fulfilled, 1 not fulfilled`.

**A product's sheet** (`src/app/logistics/warehouse/stock-forecast-drawer.svelte`) has two tabs.

- **Outlook** has Stock, Reserved, Due today and Available, one line for each warehouse and one for **All warehouses**
  where there are several. A click on a line keeps the sheet to that warehouse. Under it stands what requests waiting for
  approval want more, and the chart of the total supply and the total demand by each day. A notice on top says when goods
  run short and by how much, and how many rows are left out.
- **Sales and purchases** has the rows by day, each with one status. Rows that are not counted come first: those with no
  date, then those whose date has passed (**Arrival overdue**, **Delivery overdue**). Reserved goods come next, each with
  when it would be released. A purchase reads **Arriving**, or **Draft purchase** while it is not in Kingdee. What the
  reader may not open is told in one sentence above the rows. This is what P's salesperson sees of the East, where N, L
  and Q are other people's:

```text
  RESIN
  01.001 · Stock · read 09:12

  Other scheduled activity included in projection: −170 MT demand (3 orders) · +150 MT incoming (1 purchases).

  Order    Status                        Quantity   Order total   Date     Balance
  P        Shortage 50 MT until 25 Jan        −60           …      7 Jan       -50   [Open] [Reserve]
```

- A row of one's own has **Reserve** or **Release**. A reserved row a manager may transfer has **Transfer**. The buttons
  show on the row under the pointer; a tap picks the row, and they stand at the foot of the sheet. **Reserve** is greyed
  out, and says why, where nothing is Available or the stock is out of date.
- **Days ahead** keeps 14, 30 or 60 days, or **All**. Picking a day on the chart shows that day's rows.

**What a salesperson sees of other people's orders.** The answer is only right if every order is counted, so the
calculation always runs over all of them, for everyone, and every balance, change and count of orders on the board is the
same whoever reads it. What is shown of an order the reader may not open is less: how many orders, how much they move,
which way, on which day, and how they stand, together. Never its number, salesperson, customer, price, total, terms or
notes, and nothing of it opens. A salesperson opens their own orders, procurement every purchase, and managers, Finance,
Logistics and the `all_orders` policies every order.

How it is kept so (`othersRead` in `src/service/stock_availability/+service.ts`, `pastOthersRead` in
`src/service/past_orders/+service.ts`):

- The `schedule` query, which the pages read lines through, holds only the orders the reader may open: the policy that
  grants it scopes it as it scopes the orders.
- Every other line is read through the `flow` query, which holds only the product, the unit, the quantities, the
  direction, the warehouse, the dates and how a line stands; and only in sums (`aggregate`), bucketed by those and by
  when the line was placed, which is what decides who is short first on a shared day. So no order id, number, owner,
  customer or price reaches the reader.
- The orders only Kingdee holds reach a salesperson through the `summary` query of `source_stock_commitments`, in sums
  too.
- The sums count every line, the reader's own too, so that composed policies (`extends`) count nothing twice: what a page
  reads whole is taken back out of them, and what is left is others'.

## 11. Keeping it, and working it out again

**A list, not a graph.** Every delivery of a product from a warehouse draws on the same goods. So a row depends on the
rows before it in the list, and on nothing else: one straight line per product and warehouse. Products do not touch each
other, and neither do warehouses: an order for three products has a row in three lists. The one tie to a single order is
the reservation, and reserved goods are out of the list.

**What is kept.** Two small things, and nothing else:

| What                                  | Where                                                                                                                                       | What it holds                                                                                                                                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reserved`                            | On each sales order line (`order_lines`)                                                                                                    | How much is reserved for the delivery, in its order's warehouse. Reserve, Release and Transfer change it, and so do an audited DO and the releases of section 5                                        |
| The stock of each day that has passed | `stock_balance_history`, one row for each product and warehouse on the day a month opens with goods held, and on each day the stock changed | What Kingdee's books say was in stock at the end of that day. A document dated back puts its rows right. A day without a row ended as the one before it in its month; a month without one held nothing |

`region_key` of a history row, and the region key of every figure in the code, is `warehouse:<id>` (`regionKeyOf` in
`src/service/quantities/+service.ts`): one warehouse, whatever its region.

The second is the past half of the line of section 2 (`src/integration/kingdee/stock-days.ts`). It is read in one question
to Kingdee: which stock month it has open, the stock, and what the documents dated from the first of that month on moved
(or from 92 days back, if that is earlier), added up there. Kingdee's database compares the answer with the last one and
sends it only when it differs, when a day has ended, or when a product or a warehouse has come or moved here. The two
belong to one moment: if anything was being written in Kingdee meanwhile, it is asked again. A page shows a day once a
read made after its end has completed. From today on nothing is kept but documents dated ahead: each has a row on its day
and on the day before, which tell the pages (`daysAheadRead`) what Kingdee's stock has let go of early.

No answer is kept. An answer stored on the row would be a second copy of the truth: every write to an order row gives the
row a new version and is looked at by Kingdee's sync, so a stored answer would make an order form that someone has open
fail to save each time the projection moved. Every screen works the answer out when it is shown. What was last told is
kept in `check_alerts`, so nobody is told the same thing twice.

**How one change is handled.**

1. An approved order, edit, reservation or Kingdee stock figure changes.
2. The `warnings` job, which runs on those changes, waits 10 seconds, so that what belongs together is looked at once,
   and reads the approved open rows of every product (`as_of: 'approved'`).
3. For each product in each warehouse it leaves out the rows dated before today and those with no date, sorts the rest,
   and goes down them once with the two running totals of section 2. What is kept in memory of that walk is one step for
   each day on which something moves; any day asked for is looked up there.
4. It tells of the orders whose answer flipped, one notice a person, and remembers what it told.

The Impact tab does step 3 twice in memory for the order's own products, with the order as it is approved and as it
stands now, and shows the rows that differ. It writes nothing. Where saving lets go of what a line reserves (the order
moves to another warehouse, or a delivery whose date has passed is given a new one), the tab counts the line without its
reservation, as the saved order will.

The cost grows with the open rows only, never with the length of the history. That is why the job takes every product
each time, and nobody has to say which ones a change touched.

## 12. What the books must keep true

1. **Every order names its warehouse.** One that came from Kingdee has none until it is chosen here: its deliveries stay
   SHORT, and its purchases bring nothing to anyone.
2. **Kingdee should refuse DOs above the ordered quantity.** A setting allows them, and each one is told.
3. **What slips gets a new date the same day.** From the day after its date a delivery keeps nothing (section 7). SOs
   that nobody collects are closed: they no longer take goods from others, but they fill the morning alert.
4. **POs that did not come get a true date.** Until then nobody can lean on them.
5. **SOs typed in Kingdee are audited there.** They are counted and flagged when they are not, and no DO can ship them.
   A PO counts only once it is audited.
6. **A delivery order is made out in time.** A reservation due soon without one is released at 08:00.
7. **Goods at a port or in transit count as stock when a Kingdee warehouse holds them,** in that warehouse alone.

## 13. Limits

- A DO that names no SO row is not read one by one: it shows only as stock that left.
- A DO for a cancelled delivery is not told on its own; it shows as stock that left, and as reserved goods missing where
  it takes them.
- The projection never suggests moving goods between warehouses. It shows each warehouse, and people decide.

## Where it lives

| Part                                 | Source                                                                                                                                                                                 |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The projection and the impact        | `src/service/projection/+service.ts`, `src/service/order_impact/+service.ts`, `src/lib/order-impact.svelte.ts`                                                                         |
| Stock by product and warehouse       | `src/service/stock_availability/+service.ts`, `src/service/quantities/+service.ts` (`regionKeyOf`)                                                                                     |
| States, moves and reservation checks | `src/service/delivery_state/+service.ts`, `src/service/reservation/{+service.ts,io.ts}`, `order_lines` `+model.ts`                                                                     |
| What is at risk, and who is told     | `src/service/projection/+service.ts` (`risksOf`), `src/service/fulfillment_warnings/+service.ts`, `src/service/warnings/{+service.ts,io.ts}`, `src/automation/+warnings.automation.ts` |
| Transfer                             | `src/automation/+give_targets.automation.ts`, `src/automation/+give_reserved.automation.ts`, `src/service/reservation/+service.ts`                                                     |
| Other people's orders, in sums       | `order_lines` `flow` query, `src/service/stock_availability/+service.ts`, `src/service/past_orders/+service.ts`, `src/lib/cover.ts`                                                    |
| Past days, and documents dated ahead | `src/integration/kingdee/stock-days.ts`, `stock_balance_history` `+days.sync.ts`                                                                                                       |
| Screens                              | `src/app/logistics/warehouse/`                                                                                                                                                         |
| Proofs                               | `src/service/**/+*.verify.tla.ts`, [`0008-proof.lean`](0008-proof.lean)                                                                                                                |

Next: [workspace capabilities](0006-workspace-capabilities.md) · [inner mechanisms](0009-inner-mechanisms-diagrams.md)
