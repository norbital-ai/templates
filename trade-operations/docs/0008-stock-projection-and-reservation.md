# Stock projection and reservation

How the workspace says whether each delivery will have its goods, and how a salesperson keeps goods for one. It serves
two rules:

1. **No overselling.** The same goods are never reserved twice, and a DO for another order cannot take them: the
   workspace refuses the first, and Kingdee's own lock refuses the second where it is switched on (section 6). Where it
   is off, such a DO is seen within 5 minutes. Every other shortage is seen with the orders it hits: before approval
   when the change is made here, within 5 minutes when it is made in Kingdee.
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

   A change made here is checked       A stock bill audited there is checked by
   before it happens: ENFORCED.        Kingdee's own lock (section 6): ENFORCED
                                       where that is switched on.
                                       Anything else is seen after: WARNING.
```

**Kingdee's stock is the only count of goods.** Goods have come in when a receipt is audited, and they have left when a
DO is audited. Nothing else moves the count.

A delivery gets one of three answers:

|                              | **RESERVED**                                                                                                                  | **OK**                                         | **SHORT**                   |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------- |
| What it means                | Goods in stock in its region are reserved for it                                                                              | The projection has goods for it on its date    | The projection has not      |
| It leans on                  | Stock that is there now                                                                                                       | Stock, or a PO due in time                     | Nothing                     |
| Can another order take them? | No. The workspace refuses a second reservation, and Kingdee's own lock, where switched on, a DO for another order (section 6) | Yes. A change approved later can make it SHORT | It has none                 |
| Who decides that             | Its salesperson                                                                                                               | The approver of that change, who sees it first | —                           |
| On the screens it reads      | Reserved                                                                                                                      | Enough stock, or Enough with PO 114            | Shortage 50 MT until 25 Jan |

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

| What                 | How it counts                                                                                                     |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Stock                | Kingdee's figure now                                                                                              |
| A delivery of an SO  | What is still to ship, on its date, from today on                                                                 |
| A PO row             | What is still to come, on its date, as it is written, from today on                                               |
| A DO, a receipt      | Nothing until it is audited. From then it counts on the day it is dated, and less is still to ship or to come     |
| A reservation        | Its goods are out of the projection for everyone else                                                             |
| Waiting for approval | Counted as it stands, with a flag, from the moment it is saved. A rejection takes it back                         |
| Not counted          | A cancelled delivery, and every SO or PO row whose date has passed or that has no date, with what it had reserved |

A sale counts whether it is linked to Kingdee or not; a purchase counts once it is in Kingdee. An order only Kingdee
holds counts too (`source_stock_commitments`), and so does one archived here that Kingdee still holds open. A product's
sheet can add the draft purchases, to see what they would change.

**How it is worked out,** one product at a time (`project` in `src/lib/projection.ts`):

1. Take the stock, less what is reserved.
2. Put the deliveries that still want goods in one list: by date, then by when they were placed.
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
  4th goes down by it, and no day before the 3rd does. Every 5 minutes the workspace works the last 92 days out anew:
  Kingdee's stock now, less every audited document dated after the day. Whatever was added, dated back, undone or
  deleted since is in that sum by itself. Only the days that come out different are written. It is proven
  ([part 4](0008-proof.lean)).
- **How far back it can change.** Kingdee takes no document dated in a month it has closed. While each month is closed
  within 60 days of its start, 92 days cover every day that can still change. A product with no stock and no stock
  document in those days held nothing on them: 0.
- **A document can be dated ahead, too.** A DO dated 8 January and audited on 6 January lowers Kingdee's stock at once.
  Its goods stay in the 6th and the 7th and leave on the 8th, as Kingdee's books will say of those days once they have
  passed. What can still ship or be reserved goes by Kingdee's stock now, which has already let them go.
- **The day counts, not the time.** What arrives on a day can go out that day. Several orders on one day share that
  day's goods, in the order they were written, and that order only decides which of them is told SHORT. An order that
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
out whenever an input of a product changes: a delivery, a reservation or a PO row here; an audited DO, a receipt, a
move or a write-off in Kingdee; a new day. It has no memory. It is worked out from the inputs alone, so it cannot drift
away from Kingdee, and the same inputs always give the same answers.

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
| A salesperson who is a member here | No                                                                    | Counted. Its notices go to the managers, and nobody can reserve for it                                                  |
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

**The Impact tab** shows this to whoever writes or changes an order, and to the approver, as a second, read-only tab
beside the order. Its counter is the number of deliveries in it that are short, the order's own included, so the effect
is seen without opening it. The same view stands in every Reserve and Give dialog, and on the approval of a
reservation.

It is live from the first line typed, on a new order and on an edit. It is worked out from two things: what is committed
now, and the order as it stands in the form (`src/lib/order-impact.ts`). Whenever either changes (another salesperson
saves, a manager approves, Kingdee's stock moves, or a quantity is typed), it is worked out again, with nobody
refreshing. Nothing is stored, so there is nothing to bring up to date and no _As of_. What the form shows is what saving
would show, as long as nobody else saves in between; and when somebody does, the form shows that too. Part 3 of the
[proof](0008-proof.lean) says why changes may be merged into one calculation without losing any.

```text
  SO P, being written                        [ Order ]  [ Impact 1 ]

  New shortages for other deliveries: 1

  order       product  status                       status without this order        date    balance
  --------------------------------------------------------------------------------------------------
  This order  RESIN    Enough stock                 —                                7 Jan        10
  L           RESIN    Shortage 50 MT until 25 Jan  Enough stock · 10 MT left        20 Jan      -50
  Q           RESIN    Enough with PO 114           Enough with PO 114 · 80 MT left  2 Feb        20
```

The tab is the projection worked out twice, with this order and without it, and the rows that differ. Nothing is
estimated. A line of the order with no date, or whose date has passed, is counted on no day, so it touches nobody: the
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
  as every change does. It is checked against Available when it is saved (`checkReserve` in `src/lib/reservation.ts`).
  That goes by Kingdee's stock as it was last read: 5 minutes ago at most when all runs well, and refused when that is
  older than **Say that stock is out of date after** (Trade configuration → Reminders, 30 minutes to start with).
  When two reach for the last goods at once, one gets them. While it waits it counts as it stands, so nobody
  else can reserve those goods meanwhile. At the approval it must still fit Kingdee's stock and — when the approval
  raises what is reserved in that region — Available (`reservedGone`): if stock has left or new deliveries due today
  leave Available negative, the approval is refused until the reservation is lowered or the stock holds it again. Once
  approved it is written into Kingdee as a lock, where that is switched on (section 6).
- **Release** lets go of all or part. Only the delivery's own salesperson can. It takes effect at once, with no
  approval, because it can make nobody short.
- **Released at its date.** A reservation counts while its delivery is dated today or later. From the day after, it
  counts for nothing, and a new date does not bring it back. Nothing has to run at midnight for this: the projection and
  Available leave it out, Kingdee's lock comes off at the next read of the order lines, and the 08:00 run of `warnings`
  clears what is left of it on the line. The delivery leaves the projection the same day (section 2).
- **Give** moves all or part of a reservation to another delivery of the same product that ships from the same region
  and still wants goods. Only the salesperson who reserved the goods can start it, and it goes to a manager with the
  Impact tab. Nothing has to be Available, because the total that is reserved in the region stays the same.
- **Ask** is a message to whoever has reserved goods of the product in that region, for a delivery dated today or
  later (`ask_for_goods`). It says how much is asked for and for which order of the asker's own, and opens the product,
  where Release and Give are. Whoever asks need not know whose the goods are, and is not told: section 10. A salesperson
  who cannot open the asker's order hands goods over by Release, and the asker reserves them.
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
the delivery's reservation goes down by the same amount, as Kingdee lowers its own lock. A line that is closed, or wants
less, keeps no more reserved than it still has to ship. A DO that is saved and not audited reserves nothing. It does not
have to: in each region the goods that a delivery due today needs are left out of Available, so nobody else can reserve
them while the DO waits for its audit.

## 6. What a reservation stops

**Here it stops every other order. In Kingdee it stops a DO through Kingdee's own lock. That stop is in the Kingdee
program, not in the database itself. Nothing is added to Kingdee's database: no table, no trigger, no setting.**

**The workspace's half is one choice, and it starts off.** It is **Reserved stock** in the Kingdee connection's settings
(`stockLocks`), and it stays at **Do not lock it** until the check of section 12 has passed on the account set. Until
then the workspace writes no lock, and a DO that takes reserved goods is a WARNING: it is seen within 5 minutes.
Everything this section says of locks holds from the day it is switched on.

**Why the workspace alone is not enough.** Kingdee keeps one figure for each lot in each warehouse: what is in stock.
_Reserved_ and _Available_ are figures of the workspace, so without help Kingdee takes any DO, and the workspace could
only see it afterwards.

**Kingdee's own lock.** Kingdee can lock stock for an SO row: so many KG of one lot in one warehouse. Its setting is
`UseLockStock` (`t_SystemProfile`, category `IC`). The workspace writes each reservation as such a lock, the same row
that Kingdee's own Lock button writes (`t_LockStock`, type 81, for the SO row, lot and warehouse), and marks the SO row
as locked (`SEOrderEntry.FLockFlag`). Kingdee's users then see reserved goods as locked in Kingdee itself.

```text
  L has reserved 60 MT of RESIN in the East. The workspace has written it into
  Kingdee as a lock for L on a lot of 100 MT, so 40 MT of that lot are free.

  IN THE WORKSPACE                    IN THE KINGDEE PROGRAM
  another order tries to reserve      the warehouse audits a DO out of that lot
  more than is Available                    |
        |                             for another order, 40 MT or less -->  AUDITED
        v                             for another order, 70 MT ---------->  REFUSED
  REFUSED, before it happens          for L itself, its 60 MT ----------->  AUDITED

  Both say no before any goods move: ENFORCED.
```

**What Kingdee does with a lock.** This is read from the Kingdee program's own audit code and its own Lock function.

| When                                               | What the Kingdee program does                                                                                                                                                                                                                                                                 |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A stock bill is audited: a DO, a move, a write-off | For every lot the bill takes from, it compares what is left in the lot with what is locked there. If less is left, it refuses and says: 有锁库，当前操作会导致库存不足锁库！不能更新库存！ (there is locked stock, this would leave the stock short of the lock, the stock cannot be updated) |
| The locked order's own DO is audited               | It first lowers that order's lock by what the DO ships, so the order's own goods pass                                                                                                                                                                                                         |
| An audit would take a lot below zero               | It refuses, unless the warehouse is set to allow it                                                                                                                                                                                                                                           |
| Someone presses Kingdee's Lock button              | It refuses when the lot holds less than what is locked already plus the new lock                                                                                                                                                                                                              |

**Tried on a test copy of Kingdee.** These are Kingdee's own checks, run by hand in one step that was undone, with a lock
written the way Kingdee writes one:

| With 100 MT in one lot                    | What Kingdee's check said                |
| ----------------------------------------- | ---------------------------------------- |
| L locks 60 MT                             | Taken                                    |
| Another order locks 50 MT more            | Refused by the Lock function             |
| A DO for another order, 70 MT, is audited | Refused                                  |
| A DO for another order, 40 MT, is audited | Taken                                    |
| Then 1 KG more for another order          | Refused                                  |
| L's own DO for its 60 MT is audited       | Taken, and L's lock went down to nothing |

**The database itself refuses nothing.** On a test account set, a DO for another order was written straight into the
database, for more than the free part of a locked lot. The database took the save and the audit, left the lot holding
less than was locked, and then let it go below zero. All of it was undone. A database refuses only through a trigger or
a check. Kingdee's database has some: it refuses the deleting of an audited DO or SO, for one. It has none about
quantities, neither for a lock nor for stock below zero, and the workspace adds none. So Kingdee's lock stops whoever
works in the Kingdee program, which is how DOs are made, and it does not stop anything that writes into the database
directly.

**How sure this is.** Kingdee's own code was read, and its checks were run by hand on test copies. Someone still has to
see the refusal once on the screen of the Kingdee program (section 12).

**What follows for the workspace** (`src/integration/kingdee/stock-locks.ts`).

- **A lock names a lot.** For each reservation the workspace takes the free part of its region's lots, in a fixed order,
  and writes one lock for each lot. The same stock and the same reservations always give the same rows. What no lot of
  the region can hold is left unlocked.
- **It checks as Kingdee does.** Before writing a lock it makes the Lock function's own check, in the same transaction:
  the lot must hold what is locked there already plus the new lock.
- **Kingdee refuses at the audit,** not when the DO is saved. Until the audit nothing has moved.
- **The workspace keeps Kingdee's locks equal to its reservations.** The `order_lines` `kingdee` sync compares the two
  and puts right what differs whenever a reservation is sent, and at the end of every read of the order lines, every 5
  minutes. So a lock follows Kingdee's stock, an ended order and a date that has passed within 5 minutes.
- **The warehouse stays free** to ship any order out of the unlocked part of a lot, or out of another lot.
- **The workspace owns Kingdee's sales-order locks.** A lock made by hand in Kingdee for an SO row that reserves nothing
  here is taken off at the next read: reservations are made only here. So one workspace only, for each Kingdee
  database, switches it on. Release the reservations before switching it off: what is locked then stays locked.
- **A DO audited from the workspace,** on an approved credit release, is checked the same way, and is refused when it
  would take stock locked for another order.

**What it does not stop.** A stock figure changed by hand, anything that writes into Kingdee's database without going
through the Kingdee program, and an order closed or given to another salesperson. These stay warnings (section 9).

**What was set aside.** A rule of the workspace's own inside Kingdee's database would also stop a DO, and Kingdee's
database is not changed. Holding the stock row locked from an open connection would stop everyone, the reserved order's
own DO included, and would make Kingdee hang. Making every DO from the workspace would work too, and it would change how
the warehouse works.

So in this document **ENFORCED** means it is refused before it happens, here or by the Kingdee program through its lock.
**WARNING** means it can still happen, and is seen after.

## 7. Every case has an outcome

**The states of a delivery.** It is always in exactly one of six (`deliveryState` in `src/lib/delivery-state.ts`).

| State      | What it means                                                              | Has goods reserved |
| ---------- | -------------------------------------------------------------------------- | ------------------ |
| NOT PLACED | Written here, waiting for a manager's approval                             | What it asked for  |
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

The other three states: NOT PLACED becomes OPEN, or RESERVED, when a manager approves it, and until then it counts as it
stands, with a flag; nothing can be started from it meanwhile. CANCELLED becomes OPEN when its salesperson restores it.
SHIPPED is the end. Its quantity cannot go below what has shipped. A DO that is saved and not audited is not an event. A
row or an order that is closed or voided in Kingdee is a Cancel that came from Kingdee.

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

| What is refused                                                                        | What to do instead                                    |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Reserving more than is Available in the region                                         | Reserve less, or Ask whoever has reserved goods there |
| Reserving more than the line still has to ship, or on a purchase                       | Reserve what is still to ship, on a sales order       |
| Reserving for an order that names no warehouse                                         | Name its warehouse                                    |
| Reserving for, or giving to, a delivery dated before today                             | Give it a new date                                    |
| Reserving on an order Kingdee voided or closed                                         | Nothing: it is ended                                  |
| Release or Give by anyone but the salesperson who reserved                             | Ask whoever has reserved goods there                  |
| Reserving while Kingdee's stock is out of date, or for a product that says CANNOT TELL | Try again later, or have the row put right            |
| Reserving in a region where the product is SHORT                                       | Someone releases, or the stock is put right           |
| Approving a reservation that Kingdee's stock no longer holds                           | Lower the reservation first                           |

Give offers only deliveries in the same region, of orders the giver may open. Reserving in another region takes what is
Available there.

**The smaller machines.** Nothing else has hidden states:

| Thing                                               | Its states                                      | What moves it                                                                                                                             |
| --------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| An order                                            | WRITTEN, then IN KINGDEE, then FINISHED or VOID | A manager approves it, and it is linked. It is FINISHED when every delivery is SHIPPED or CANCELLED                                       |
| A change to an order                                | SAVED, then APPROVED or REJECTED                | A manager. It counts as it stands while it waits, and a rejection takes it back                                                           |
| A PO row                                            | DUE, PASSED or RECEIVED                         | Its date, and the receipt in Kingdee                                                                                                      |
| A row read from Kingdee                             | PLACED, PLACED WITH A FLAG, or NOT PLACED       | What it is missing (section 3)                                                                                                            |
| The link to Kingdee                                 | UP or DOWN                                      | DOWN is when the stock was last read longer ago than the setting allows. The screens then show when that was, and nothing can be reserved |
| Kingdee's lock for a reservation, where switched on | WRITTEN or DIFFERENT                            | Compared whenever a reservation is sent and at every read of the order lines. The workspace writes again what differs                     |
| The stock of a product in a region                  | ENOUGH or SHORT                                 | SHORT is when Kingdee's stock there is below what is reserved there (section 9)                                                           |

The projection and an Ask have no states: one is worked out from the inputs each time, the other is a message.

## 8. What is guaranteed

**The rules, and who keeps each.**

| #   | Rule                                                                                                                                                | When it is done here                                                                                                     | When it is done in Kingdee                                                                                                                                                                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | In every region, what is reserved is never more than Kingdee's stock there                                                                          | **ENFORCED,** by the stock as last read. A Reserve beyond Available is refused, and Give stays inside a region           | **ENFORCED** by Kingdee's own lock, where switched on, for every stock bill audited in the Kingdee program: a DO, a move, a write-off. **WARNING** otherwise, and for a stock figure changed any other way: it is seen within 5 minutes, and nothing more is reserved there until it is put right |
| 2   | A reservation is never taken from its salesperson                                                                                                   | **ENFORCED.** Nobody else has a way to release or give it                                                                | **WARNING.** Whoever closes, voids or reassigns the order in Kingdee ends it. Its salesperson is told at once                                                                                                                                                                                     |
| 3   | A reservation never uses goods that a delivery due today needs in its region                                                                        | **ENFORCED.** Available leaves them out                                                                                  | Cannot be done there: reservations are made only here                                                                                                                                                                                                                                             |
| 4   | No change makes another order short without someone seeing it                                                                                       | **ENFORCED.** The Impact tab lists them before the approval                                                              | **WARNING.** Their salespeople are told after, and that it came from Kingdee                                                                                                                                                                                                                      |
| 5   | A delivery is in exactly one state, and the same inputs give the same answers                                                                       | **ENFORCED** by how it is built                                                                                          | —                                                                                                                                                                                                                                                                                                 |
| 6   | A row that cannot be placed is never dropped in silence                                                                                             | **ENFORCED.** It is counted the cautious way or listed, with its flag                                                    | —                                                                                                                                                                                                                                                                                                 |
| 7   | An answer holds while the inputs hold: if POs come by their dates and nothing else changes, every RESERVED or OK delivery has its goods on its date | Nobody enforces this. It follows when the three assumptions below hold                                                   |                                                                                                                                                                                                                                                                                                   |
| 8   | Every day, passed, today or ahead, says what the documents and the open orders make of it, as they stood at the last read                           | **ENFORCED** from 92 days back to the last day anything is dated. Worked out anew at every read, every 5 minutes. Proven | It rests on the two facts about Kingdee below                                                                                                                                                                                                                                                     |

**What is assumed about people.** A and C cannot be enforced by anything. B is enforced by Kingdee's own lock, where it
is switched on.

| #   | Assumed                                                                                                                                                        | If it is wrong                                                | How it shows                                                                                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A   | Kingdee's stock is right: a receipt is audited when goods have come in, a DO when they leave                                                                   | Goods that are not there get reserved                         | Not seen until the stock is put right or the late DO is audited. Then the product may be SHORT: a **WARNING**                                                                                          |
| B   | The warehouse takes goods out of a region, for a delivery or for a move, only out of that delivery's own reservation or out of goods nobody has reserved there | Reserved goods leave for another order, or for another region | **ENFORCED** by Kingdee's own lock where it is switched on (section 6): the audit is refused. Otherwise, and for anything that does not go through the Kingdee program, a **WARNING** within 5 minutes |
| C   | PO dates and delivery dates are kept true                                                                                                                      | A row says OK or SHORT wrongly                                | A **WARNING** every morning for each delivery and PO whose date passed unfulfilled, or that has none. Every row shows what it leans on                                                                 |

So that B is not a surprise at the audit, the product's sheet shows the warehouse both figures for each region: what
the delivery has reserved, and Stock less Reserved.

**What rule 8 rests on.** Three facts about Kingdee:

- Kingdee's books are its stock now, less every audited document dated after the day. On a test account set this sum
  equalled Kingdee's own closed month-end books for every product and warehouse, month after month, but for rows written
  straight into the database. Counted by the day of the audit instead, many pairs differed each month.
- An audited DO or receipt marks its order as changed, so what is still to ship or to come is read again. On a test
  account set the order was marked right after nearly every one, and after the rest the document itself had been touched
  again since.
- No document is dated in a month that Kingdee has closed.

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
  way and in any order. Random lives of a product, with documents dated back and dated ahead, orders written, moved,
  shipped, closed and voided, and nights passing, go through the workspace's own code in its tests
  (`tests/stock-every-day.test.ts`): after each input every day is held to the proven rule. The proof's own definitions,
  run by Lean on 600 random histories, gave the workspace's figure on each of 27,000 days. A test account set's year was
  played again as it happened, each document reaching the code on the day it was audited: the past it showed was what the
  books said on that day, at every point.
- Rules 1 and 3 have a machine-checked proof for any number of deliveries, region by region, and so has the heart of 4
  and 7: a new delivery or a reservation moves what is left on exactly the rows section 4 names
  ([`0008-proof.lean`](0008-proof.lean)).
- The pictures of sections 1, 4 and 5 pass as tests, row by row. 3,000 random steps against a plain count left no
  region with more reserved than it holds. 200 random commits gave the same answer in the form as on the saved order.
- Kingdee's own lock was read in the Kingdee program, and its checks were run by hand on a test copy (section 6). The
  lock job ran on a test account set through the workspace's own code: reserve, release, two at once, a DO that ships
  part, and 40 random rounds. No lot was ever locked past its stock.

**What it does not promise.**

- That an OK order keeps its goods. A change approved later can make it SHORT. The approver sees it first, and a
  reservation rules it out.
- That a PO comes on its date.
- That the figures are Kingdee's of this second. The stock, the days and the orders are each read every 5 minutes, one
  after another: just after an audit they can differ for a few minutes.
- That the refusal has been seen on the screen of the Kingdee program. Its code says it refuses, and its checks did refuse
  when run by hand. One person has to see it once (section 12).
- That goods on a truck are off the books. Until their DO is audited Kingdee still counts them, and so does the
  projection.
- The right lot. And for an OK row, the right warehouse: only a reservation is tied to a region.

**Full flexibility.**

| What someone wants                       | How                                                                         | Who decides                                      |
| ---------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------ |
| An order, whatever the stock             | Write it. It is never refused for stock                                     | Its salesperson, and a manager                   |
| Another date, more, less, cancel         | Change it. The Impact tab shows whom it hits                                | Its salesperson, and a manager                   |
| To be sure of the goods                  | Reserve                                                                     | Its salesperson, and a manager                   |
| To let go of goods                       | Release                                                                     | Its salesperson                                  |
| To let another order have reserved goods | Give, inside one region                                                     | The salesperson who reserved them, and a manager |
| Goods that someone else has reserved     | Ask, then their Release or Give                                             | The salesperson who reserved them                |
| To act for a salesperson who is away     | Change the order's salesperson in Kingdee. The one who was replaced is told | As usual                                         |

Any way of sharing out the goods that fits Kingdee's stock can be reached. Goods nobody has reserved go to whichever
order is written, re-dated or reserved, with the approver seeing whom it hits. Reserved goods go to any other delivery
in the same region by Give: in every situation Give was refused only to a delivery dated before today, or to one that
ships from another region. And no delivery was ever stuck.

Three things are not possible here, on purpose: taking another order's reserved goods, reserving goods that are not in
stock in the order's region, and making another order short without an approver seeing it first.

## 9. Detection

What Kingdee's own lock does not refuse, the workspace cannot stop. It sees it at its next read of Kingdee, which is
every 5 minutes for orders, audited DOs and the stock, and tells whoever must act. The stock is read as often as the DOs
on purpose: goods that the workspace knows have left must not still count as there.

Two things tell. The `warnings` job (`src/automation/+warnings.automation.ts`, words in `src/lib/warnings.ts`) runs within
10 seconds of a change to an order, a reservation or Kingdee's stock, and at 08:00. The models tell what Kingdee did to
an order as soon as its read is written.

**Reserved goods are missing, or at risk.**

| What is seen                          | How                                                                                                                                 | Who is told                                                                                                                            | What happens                                                                                                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **SHORT:** reserved goods are missing | In a region, what is reserved is more than Kingdee's stock there. Checked for a product whenever its stock or a reservation changes | The salespeople who reserved it there and the managers, with what each of them has reserved. At once, and every morning while it lasts | Nothing more can be reserved for the product in that region until someone releases, or the stock is put right. The workspace does not choose who |
| A DO for more than its order says     | What has shipped on a row is more than was ordered                                                                                  | Its salesperson and the managers, once                                                                                                 | —                                                                                                                                                |

If Kingdee's stock is right, the first check is exact: reserved goods are missing in a region if, and only if, what is
reserved there is more than Kingdee's stock there. So this one comparison sees every way reserved goods can be lost: a
DO or a move against assumption B, a write-off, a stock correction.

A DO is seen once it is audited, never while it is only saved. So the check tells after the goods are off Kingdee's
books, not before.

**An answer changed.**

| What is seen                            | How                                                                | Who is told                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| A delivery becomes SHORT, or more SHORT | Its answer is worse than what was last told (over approved orders) | Its salesperson, at once, once the change is approved (pending approvals show in live Impact only)  |
| A delivery was not fulfilled            | Its date has passed and it is not shipped                          | Its salesperson, every morning. The managers hear how many, by salesperson                          |
| A PO did not come                       | Its date has passed and it is not received in full                 | Its buyer, every morning. Who leaned on it is now SHORT, and is told so                             |
| A reservation has run out               | Its delivery's date has passed                                     | What is left of it is cleared that morning. The delivery is told as not fulfilled                   |
| A delivery is coming up                 | It is due within the next days (14 to start with)                  | Its salesperson and whoever handles its logistics, once per order and date, marked when it is short |

**A row needs putting right** (section 3).

| What is seen                                             | Who is told                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A row carries a flag: no date, no warehouse, not audited | Its salesperson, or its buyer for a PO row. The managers when it has neither. Every morning, until it is put right |
| A row is not placed, or a product says CANNOT TELL       | The administrators, every morning, until it is put right                                                           |

**Someone acted on another person's order in Kingdee.**

| What is seen                                     | Who is told                                         |
| ------------------------------------------------ | --------------------------------------------------- |
| An order or a row is closed or voided in Kingdee | Its salesperson, at once. Its reservation has ended |
| An order is given another salesperson in Kingdee | The salesperson who was replaced, at once           |

**The workspace itself.**

| What is seen                                                                                  | How                                                        | What happens                                                                                                                        |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Kingdee cannot be reached, or its stock is stale                                              | The stock was last read longer ago than the setting allows | Every screen shows when it was read. Nothing can be reserved                                                                        |
| Kingdee's lock setting is switched off, or a lock that the workspace wrote is gone or changed | Looked for at every read of the order lines                | The workspace writes the lock again. If the setting is off, the read asks for attention and the administrators are told, once a day |

**What cannot be seen.** That Kingdee's stock is wrong, until someone counts the goods. And goods that have left, until
their DO is audited.

## 10. The screens

There is no app of its own. Three places show the projection, each for one question:

| Where                      | The question it answers                                              | Who uses it                                              |
| -------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------- |
| Orders → **Delivery plan** | What might fail, and how does each product run over the coming days? | A salesperson for their own, buyers and managers for all |
| An order's **Impact** tab  | Will this order have its goods, and whom does it hit?                | Its salesperson, and the approver                        |
| A product's sheet          | What is reserved, and what can be moved?                             | Everyone. The buttons are on one's own deliveries        |

The Warehouse's **Stock** tab shows what there is now, not what is to come: stock, reserved, due today and Available,
with its picker for one region.

Nobody gets a new right. A reader sees whole only the orders they may open, through the `schedule` output; everyone
else's lines count through the `flow` output, in sums alone (section 10). The answers and the Delivery plan are for a
product over all regions, as the projection is. Stock, Reserved and Available are shown region by region: on the Stock tab, one region
at a time, and at the top of a product, all of them.

**The Delivery plan** (`src/app/operations/trade/delivery-board.svelte`). One board, and nothing beside it that adds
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
  order moves nothing more. A test holds every row to this (`tests/delivery-board.test.ts`).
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
  picked as a range of up to 92 days, or stepped with the arrows; **Today** comes back. It goes back no further than the
  92 days Kingdee's books are kept for.
- **0 and a dash.** A day Kingdee's books are kept for, with no stock record for the product up to it, held nothing: 0.
  A dash means nothing is known of that day: the books were not read through it yet.
- It lists the products that something is planned for, what runs short first. The others have only their stock, which
  is in the Warehouse.

A line is **at risk** when (`src/lib/delivery-risks.ts`):

| Risk             | When                                                                                            | What puts it right                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Shortage         | The goods will not be there on its day                                                          | Reserve, buy, or give it another date                        |
| Overdue delivery | Its date has passed and it is not fulfilled                                                     | Deliver it and audit the DO, give it a new date, or close it |
| Overdue purchase | Its date has passed and it has not arrived                                                      | Audit the receipt, give it a new date, or close it           |
| Missing details  | No date, no warehouse, not audited, a product not known here, or a quantity that cannot be read | Fill it in                                                   |

**A click on a day** opens the product on that day, with its figures over its orders. They add up the same way: the
balance before, changed by what the day moved, is the balance after (`dayFigures` in `src/lib/delivery-board.ts`).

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

**A product: where goods are managed** (`src/app/operations/warehouse/stock-forecast-drawer.svelte`). It is the sheet
that opens from the Stock tab and the Delivery plan, in two tabs. **Outlook** has the four figures, one line for each region
the product is in, the chart of both running totals and what to buy. **Sales and purchases** has the rows by day, each
with its status. Rows that are not counted come first: those with no date, then those whose date has passed, each
saying why. This is what P's salesperson sees:

```text
  RESIN                    To buy 50                        Stock read 09:12
  East        Stock 100    Reserved 60    Due today 30    Available 10

  ( chart: the goods there by each day, and the goods wanted so far )

  order      date       change   balance   status
  L          20 Jan        -60         —   Reserved                       [Ask]
  N           6 Jan        -30        10   Enough stock
  P           7 Jan        -60       -50   Shortage 50 MT until 25 Jan    [Reserve]
  PO 114     25 Jan       +150         —   Confirmed purchase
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

How it is kept so (`othersRead` in `src/lib/stock-availability.ts`, `pastOthersRead` in `src/lib/past-orders.ts`):

- The `schedule` output, which the pages read lines through, holds only the orders the reader may open: the policy
  that grants it scopes it as it scopes the orders.
- Every other line is read through the `flow` output, which holds only the product, the unit, the quantities, the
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

| What                                  | Where                                                                                        | What it holds                                                                                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reserved`                            | On each sales order line (`order_lines`)                                                     | How much is reserved for the delivery, in the region of its order's warehouse. Reserve, Release and Give change it, and so does an audited DO           |
| The stock of each day that has passed | `stock_balance_history`, one row for each product, region and day on which the stock changed | What Kingdee's books say was in stock at the end of that day. A document dated back puts its rows right. A day without a row ended as the one before it |

The second is the past half of the line of section 2 (`src/integration/kingdee/stock-days.ts`). It is read every 5
minutes, in one question to Kingdee: the stock, and what the documents dated from 92 days back on moved, added up there.
Kingdee's database compares the answer with the last one and sends it only when it differs, when a day has ended, or
when a product or a warehouse has come or moved here. The two belong to one moment: if anything was being written in
Kingdee meanwhile, it is asked again. A page shows a day once a read made after its end has completed. The other half,
from today on, is not kept, but for documents dated ahead: each has a row on its day and on the day before, which tell the
pages (`daysAheadRead`) what Kingdee's stock has let go of early.

No answer is kept. An answer stored on the row would be a second copy of the truth: every write to an order row is also
sent on to Kingdee's sync and gives the row a new version, so a stored answer would re-read the Kingdee order each time
the projection moved and could make an order form that someone has open fail to save. Every screen works the answer out
when it is shown. What each person was last told is kept in `check_alerts`, so nobody is told the same thing twice.

The running totals are not kept either. The inputs are the rows there are already: order rows, PO rows and Kingdee's
stock.

**How one change is handled.**

1. An approved order, edit, reservation, PO row or Kingdee stock figure changes.
2. The `warnings` job, which runs on those changes, waits 10 seconds, so that what belongs together is looked at once,
   and reads the approved open rows of every product (`as_of: 'approved'`).
3. For each product it leaves out the rows dated before today and those with no date, sorts the rest by day, and goes
   down them once with the two running totals of section 2. What is kept in memory of that walk is one step for each
   day on which something moves; any day asked for is looked up there.
4. It tells the salespeople whose answer got worse, and remembers what it told.

The Impact tab does step 3 twice in memory for the order's own products, with the order and without it, and shows the
rows that differ. It writes nothing.

**Why this, and nothing cleverer.** The work is small. A product has a handful of open rows, and a few dozen at most.
Working one product out twice takes a few millionths of a second. A book of a few hundred open rows over about a hundred
products is worked out whole in milliseconds, and one order in under a millisecond. A structure that updates itself
change by change would save nothing here, and it would be a second copy of the truth that can go wrong. Working a
product out afresh cannot disagree with its inputs. The cost grows with the open rows only, never with the length of the
history. That is why the job takes every product each time, and nobody has to say which ones a change touched.

## 12. What the books must keep true

1. **Before switching on Kingdee's lock, someone sees it work once, in the Kingdee program on a test account set.** The
   workspace, or a person with Kingdee's Lock button, locks part of a lot for one SO. Then a DO for another SO, for more
   than the free part of that lot, is audited: the program must refuse it. And the locked SO's own DO is audited: it
   must go through, and the lock must go down. Check too that `UseLockStock` is on, that no warehouse allows stock below
   zero, and that the write login may write, change and remove rows of `t_LockStock`.
2. **Kingdee should refuse DOs above the ordered quantity.** A setting allows them; until it is changed, each one is
   told.
3. **What slips gets a new date the same day.** From the day after its date a delivery keeps nothing (section 7). SOs
   that nobody collects are closed: they no longer take goods from others, but they fill the morning notices.
4. **POs that did not come get a true date.** Until then nobody can lean on them.
5. **SOs name their warehouse, and SOs typed in Kingdee are audited there.** Both are counted and flagged when they do
   not, and cannot do everything (section 3).
6. **Decide whether goods at a port or in transit count as stock.** Kingdee counts whatever its warehouses hold, and so
   does the projection.

## 13. What is not built

- A DO that names no SO row is not read one by one: it shows only as stock that left.
- A DO for a cancelled delivery is not told on its own; it shows as stock that left, and as SHORT where it takes
  reserved goods.
- The refusal of Kingdee's lock has not yet been seen on the screen of the Kingdee program (section 12).

## Where it lives

| Part                                 | Source                                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| The projection and the impact        | `src/lib/projection.ts`, `src/lib/order-impact.ts`, `src/lib/order-impact.svelte.ts`         |
| Stock by product and region          | `src/lib/stock-availability.ts`, `src/lib/quantities.ts` (`regionKeyOf`)                     |
| States, moves and reservation checks | `src/lib/delivery-state.ts`, `src/lib/reservation.ts`, `order_lines` `+model.ts`             |
| What is at risk, and who is told     | `src/lib/delivery-risks.ts`, `src/lib/warnings.ts`, `src/automation/+warnings.automation.ts` |
| Ask                                  | `src/automation/+ask_for_goods.automation.ts`                                                |
| Other people's orders, in sums       | `order_lines` `flow` output, `src/lib/stock-availability.ts`, `src/lib/past-orders.ts`       |
| Past days, and documents dated ahead | `src/integration/kingdee/stock-days.ts`, `stock_balance_history` `+days.sync.ts`             |
| Kingdee's lock                       | `src/integration/kingdee/stock-locks.ts`, `order_lines` `+kingdee.sync.ts`                   |
| Screens                              | `src/app/operations/trade/delivery-plan.svelte`, `src/app/operations/warehouse/`             |
| Proofs                               | [`0008-proof.lean`](0008-proof.lean)                                                         |

Next: [workspace capabilities](0006-workspace-capabilities.md) · [inner mechanisms](0009-inner-mechanisms-diagrams.md)
