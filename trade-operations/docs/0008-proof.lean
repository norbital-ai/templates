/-
Stock projection and reservation (0008-stock-projection-and-reservation.md): what is reserved is never more than the
stock, and a change pushes down only the deliveries it names.

Each part is one product in one warehouse. Part 1 is its reservations. Part 2 is its projection. Nothing here puts two
warehouses' lists side by side. Part 3 is the impact of one order, live while it is written. Part 4 is days passed: what
the app says of them is what Kingdee's books say, also after a document is dated back; a day of a month Kingdee has closed
is final; and a day is read right from the rows of its own month alone, however many years of rows there are. Part 5 is
every day, passed, today and ahead, after any input dated any day. Check it with:  lean 0008-proof.lean
It prints the axioms the main statements rest on. Any error means a statement is not proven.
-/

/-! ## Part 1. Reservations

One warehouse. `stock` is Kingdee's figure there, the only count of goods: a DO counts once it is audited. `reserved` is
everything reserved there. `today` is what is due today there and not reserved. A delivery whose date has passed is in
neither: it holds nothing and wants nothing until it has a new date.
Available = stock - reserved - today. -/

/-- DIRECTIVE 1. A reservation is allowed only within Available, so what is reserved never passes the stock. -/
theorem reserve_is_safe (stock reserved today x : Nat) (safe : reserved ≤ stock)
    (fits : x ≤ stock - reserved - today) : reserved + x ≤ stock := by
  omega

/-- A reservation never takes what today's deliveries need. -/
theorem reserve_leaves_today (stock reserved today x : Nat) (covered : reserved + today ≤ stock)
    (fits : x ≤ stock - reserved - today) : (reserved + x) + today ≤ stock := by
  omega

/-- TRANSFER, inside one warehouse. Moving `x` from one delivery's reservation to another's needs nothing Available: the total
reserved there is the same. -/
theorem give_is_safe (stock giver taker others x : Nat) (has : x ≤ giver) (safe : giver + taker + others ≤ stock) :
    (giver - x) + (taker + x) + others ≤ stock := by
  omega

/-- RELEASE, by its salesperson or because its date has passed. -/
theorem release_is_safe (stock reserved x : Nat) (safe : reserved ≤ stock) : reserved - x ≤ stock := by
  omega

/-- An audited DO that takes a delivery's goods out of its own reservation takes the same amount off both sides. -/
theorem own_delivery_is_safe (stock reserved own y : Nat) (part : own ≤ reserved) (within : y ≤ own)
    (safe : reserved ≤ stock) : reserved - y ≤ stock - y := by
  omega

/-- A delivery with nothing reserved may leave only out of what nobody reserved. Then every reservation still has its
goods. -/
theorem free_delivery_is_safe (stock reserved y : Nat) (free : y ≤ stock - reserved) (safe : reserved ≤ stock) :
    reserved ≤ stock - y := by
  omega

/-- SHORT. If more leaves Kingdee's books than nobody reserved, what is reserved is above the stock, and it shows. -/
theorem shortage_shows (stock reserved lost : Nat) (safe : reserved ≤ stock) (more : stock - reserved < lost)
    (had : lost ≤ stock) : stock - lost < reserved := by
  omega

/-- A DO THAT WAITS FOR ITS AUDIT reserves nothing, and loses nothing: what a delivery due today could have had
before someone else's reservation, it can still have after it. -/
theorem a_do_can_wait (stock reserved today x y : Nat) (fits : x ≤ stock - reserved - today) (due : y ≤ today)
    (could : y ≤ stock - reserved) : y ≤ stock - (reserved + x) := by
  omega

/-- TWO WAREHOUSES ADD UP. If neither has more reserved than it has in stock, neither have the two together. It is a sum
and no more: what one has left is never there for the other. -/
theorem regions_add_up (stock₁ stock₂ reserved₁ reserved₂ : Nat) (one : reserved₁ ≤ stock₁)
    (two : reserved₂ ≤ stock₂) : reserved₁ + reserved₂ ≤ stock₁ + stock₂ := by
  omega

/-- A MOVE between warehouses out of goods nobody reserved there leaves every reservation with its goods. -/
theorem move_is_safe (stock reserved y : Nat) (free : y ≤ stock - reserved) (safe : reserved ≤ stock) :
    reserved ≤ stock - y := by
  omega

/-! ## Part 2. The projection

One product in one warehouse. The deliveries stand in one list, by date, then by when they were placed, each with
what it still wants and has not reserved. `ahead acc qs` is the running total of what is wanted, down each delivery of
`qs`, after `acc` wanted before them. A delivery is OK when the goods there by its date are at least its running
total. -/

def ahead : Nat → List Nat → List Nat
  | _, [] => []
  | acc, q :: rest => (acc + q) :: ahead (acc + q) rest

def total : List Nat → Nat
  | [] => 0
  | q :: rest => q + total rest

theorem ahead_append (acc : Nat) (pre post : List Nat) :
    ahead acc (pre ++ post) = ahead acc pre ++ ahead (acc + total pre) post := by
  induction pre generalizing acc with
  | nil => simp [ahead, total]
  | cons q rest ih =>
    simp only [List.cons_append, ahead, total]
    rw [ih (acc + q), Nat.add_assoc]

/-- Putting `x` more before a list raises every running total in it by exactly `x`. -/
theorem ahead_shift (acc x : Nat) (qs : List Nat) : ahead (acc + x) qs = (ahead acc qs).map (· + x) := by
  induction qs generalizing acc with
  | nil => rfl
  | cons q rest ih =>
    have e : acc + x + q = acc + q + x := by omega
    simp only [ahead, List.map_cons, e]
    rw [ih (acc + q)]

/-- THE IMPACT VIEW, part 1. A new delivery of `x` changes nothing for the deliveries before it, and puts exactly `x`
ahead of each one after it. So the deliveries it pushes down are the later ones with less than `x` to spare. -/
theorem new_order_touches_only_later (x : Nat) (before after : List Nat) :
    ahead 0 (before ++ x :: after)
      = ahead 0 before ++ (total before + x) :: (ahead (total before) after).map (· + x) := by
  rw [ahead_append]
  simp only [ahead, Nat.zero_add]
  rw [ahead_shift]

theorem without_the_new_order (before after : List Nat) :
    ahead 0 (before ++ after) = ahead 0 before ++ ahead (total before) after := by
  rw [ahead_append, Nat.zero_add]

/-- Running totals only grow down the list. -/
theorem ahead_le (acc : Nat) (qs : List Nat) : ∀ a ∈ ahead acc qs, a ≤ acc + total qs := by
  induction qs generalizing acc with
  | nil => intro a h; simp [ahead] at h
  | cons q rest ih =>
    intro a h
    simp only [ahead, List.mem_cons] at h
    simp only [total]
    rcases h with h | h
    · omega
    · have := ih (acc + q) a h
      omega

/-- The goods go to the earliest dates first: if a delivery is OK, so is every delivery before it. -/
theorem ok_is_a_prefix (goods q : Nat) (before : List Nat) (ok : total before + q ≤ goods) :
    ∀ a ∈ ahead 0 before, a ≤ goods := by
  intro a h
  have := ahead_le 0 before a h
  omega

/-- More goods, or goods sooner, never push anyone down. -/
theorem more_goods_never_hurt (a goods more : Nat) (ok : a ≤ goods) : a ≤ goods + more := by
  omega

/-- THE IMPACT VIEW, part 2. Reserving `x` for a delivery takes `x` out of the goods and `x` out of what it still wants.
For that delivery and every later one, both sides fall by `x`: nothing changes. Only the deliveries before it lose. -/
theorem reserving_spares_later (acc q x : Nat) (after : List Nat) (part : x ≤ q) :
    ahead (acc + q) after = (ahead (acc + (q - x)) after).map (· + x) := by
  have e : acc + q = acc + (q - x) + x := by omega
  rw [e, ahead_shift]

theorem same_answer_after_reserving (a goods x : Nat) (has : x ≤ goods) : a + x ≤ goods ↔ a ≤ goods - x := by
  omega

/-- Releasing, lowering or cancelling only takes from the running totals, so it pushes nobody down. -/
theorem letting_go_never_hurts (a goods x : Nat) (ok : a ≤ goods) : a - x ≤ goods := by
  omega

/-- THE ANSWER HOLDS. If the goods cover the last running total, every delivery in the list is OK: sent in order, none
of them runs out. -/
theorem all_ok_if_last_is (goods : Nat) (qs : List Nat) (ok : total qs ≤ goods) : ∀ a ∈ ahead 0 qs, a ≤ goods := by
  intro a h
  have := ahead_le 0 qs a h
  omega

/-! ## Part 3. The impact is live

The impact of an order is one function of two things: what is committed, and the order as it stands now. It keeps
nothing. Three things follow, for any such function, and the app's calculation is one.

1. Changes can be merged: however many came since it was last worked out, working it out once at the end gives the same.
2. It needs the rows of the order's own products only, so a change elsewhere cannot move it.
3. What is shown while the order is being written is what the saved order shows after the commit. -/

/-- What happens on a page: something is committed or typed (`change`), or the impact is worked out and shown (`work`). -/
inductive Step (Change : Type) where
  | change : Change → Step Change
  | work : Step Change

/-- What the page holds: the state of things, and the impact it shows. -/
structure Page (State Shown : Type) where
  state : State
  shown : Shown

def step {State Change Shown : Type} (apply : State → Change → State) (impact : State → Shown)
    (page : Page State Shown) : Step Change → Page State Shown
  | .change c => { page with state := apply page.state c }
  | .work => { page with shown := impact page.state }

def run {State Change Shown : Type} (apply : State → Change → State) (impact : State → Shown)
    (page : Page State Shown) (steps : List (Step Change)) : Page State Shown :=
  steps.foldl (step apply impact) page

/-- The changes among the steps, in the order they came. -/
def changes {Change : Type} : List (Step Change) → List Change
  | [] => []
  | .change c :: rest => c :: changes rest
  | .work :: rest => changes rest

/-- When the impact is worked out never touches the state: it is only ever read. -/
theorem working_out_is_read_only {State Change Shown : Type} (apply : State → Change → State)
    (impact : State → Shown) (page : Page State Shown) (steps : List (Step Change)) :
    (run apply impact page steps).state = (changes steps).foldl apply page.state := by
  induction steps generalizing page with
  | nil => rfl
  | cons s rest ih =>
    cases s with
    | change c => simpa [run, step, changes] using ih { page with state := apply page.state c }
    | work => simpa [run, step, changes] using ih { page with shown := impact page.state }

/-- COALESCING. Whatever was skipped on the way, once the impact is worked out it is the impact of every change so far. -/
theorem coalescing_loses_nothing {State Change Shown : Type} (apply : State → Change → State)
    (impact : State → Shown) (page : Page State Shown) (steps : List (Step Change)) :
    (run apply impact page (steps ++ [.work])).shown = impact ((changes steps).foldl apply page.state) := by
  have h := working_out_is_read_only apply impact page steps
  simp only [run, List.foldl_append, List.foldl_cons, List.foldl_nil, step] at *
  rw [h]

/-- So two pages that saw the same changes show the same, however often each worked it out on the way. -/
theorem every_page_agrees {State Change Shown : Type} (apply : State → Change → State) (impact : State → Shown)
    (one two : Page State Shown) (often seldom : List (Step Change)) (start : one.state = two.state)
    (same : changes often = changes seldom) :
    (run apply impact one (often ++ [.work])).shown = (run apply impact two (seldom ++ [.work])).shown := by
  rw [coalescing_loses_nothing, coalescing_loses_nothing, start, same]

/-- One open line: the order and product it is of, and everything else about it. -/
structure Row (Rest : Type) where
  order : Nat
  product : Nat
  rest : Rest

/-- The lines of one product that are not this order's. -/
def others {Rest : Type} (order product : Nat) (rows : List (Row Rest)) : List (Row Rest) :=
  rows.filter (fun r => r.product == product && r.order != order)

/-- The lines of one product that are this order's. -/
def own {Rest : Type} (order product : Nat) (rows : List (Row Rest)) : List (Row Rest) :=
  rows.filter (fun r => r.product == product && r.order == order)

/-- The impact on one product: what differs between the projection without the order and with it. `project` and `differ`
stand for any two functions, as the app's are functions of the rows alone. -/
def impactOn {Rest P D : Type} (project : List (Row Rest) → P) (differ : P → P → D) (order product : Nat)
    (rows mine : List (Row Rest)) : D :=
  differ (project (others order product rows)) (project (others order product rows ++ own order product mine))

/-- What a commit of the order leaves: its old lines go, the written ones are there, and no other line is touched. -/
def commit {Rest : Type} (order : Nat) (rows written : List (Row Rest)) : List (Row Rest) :=
  rows.filter (fun r => r.order != order) ++ written

/-- SCOPE. Rows of other products never reach the calculation, so it can be given the order's products only. -/
theorem only_its_products_matter {Rest P D : Type} (project : List (Row Rest) → P) (differ : P → P → D)
    (order product : Nat) (rows mine : List (Row Rest)) :
    impactOn project differ order product rows mine
      = impactOn project differ order product (rows.filter (fun r => r.product == product)) mine := by
  have e : others order product rows = others order product (rows.filter (fun r => r.product == product)) := by
    simp only [others, List.filter_filter]
    congr 1
    funext r
    cases r.product == product <;> simp
  simp only [impactOn, e]

/-- A change that only adds lines of other products moves nothing. -/
theorem a_change_elsewhere_moves_nothing {Rest P D : Type} (project : List (Row Rest) → P) (differ : P → P → D)
    (order product : Nat) (rows added mine : List (Row Rest)) (elsewhere : ∀ r ∈ added, r.product ≠ product) :
    impactOn project differ order product (rows ++ added) mine = impactOn project differ order product rows mine := by
  have e : others order product added = [] := by
    simp only [others, List.filter_eq_nil_iff]
    intro r h
    simp [elsewhere r h]
  have f : others order product (rows ++ added) = others order product rows := by
    simp only [others, List.filter_append] at *
    rw [e, List.append_nil]
  simp only [impactOn, f]

theorem others_after_commit {Rest : Type} (order product : Nat) (rows written : List (Row Rest))
    (its : ∀ r ∈ written, r.order = order) :
    others order product (commit order rows written) = others order product rows := by
  have none : others order product written = [] := by
    simp only [others, List.filter_eq_nil_iff]
    intro r h
    simp [its r h]
  simp only [others, commit, List.filter_append] at *
  rw [none, List.append_nil, List.filter_filter]
  congr 1
  funext r
  cases r.order != order <;> simp

theorem own_after_commit {Rest : Type} (order product : Nat) (rows written : List (Row Rest)) :
    own order product (commit order rows written) = own order product written := by
  have none : own order product (rows.filter (fun r => r.order != order)) = [] := by
    simp only [own, List.filter_filter, List.filter_eq_nil_iff]
    intro r _
    simp only [bne, Bool.and_eq_true, Bool.not_eq_true', not_and, Bool.not_eq_false, beq_iff_eq]
    intro a
    exact a.2
  simp only [own, commit, List.filter_append] at *
  rw [none, List.nil_append]

/-- THE PREVIEW IS THE RESULT. For a new order or a changed one: what its form shows, laid over what is committed, is what
the saved order shows once the same lines are committed. -/
theorem preview_is_what_commit_shows {Rest P D : Type} (project : List (Row Rest) → P) (differ : P → P → D)
    (order product : Nat) (rows written : List (Row Rest)) (its : ∀ r ∈ written, r.order = order) :
    impactOn project differ order product rows written
      = impactOn project differ order product (commit order rows written) (commit order rows written) := by
  simp only [impactOn, others_after_commit order product rows written its, own_after_commit]

/-! ## Part 4. The days that have passed

One product in one warehouse. Kingdee's books go by the date written on a document: what was there at the end of a day is
what it started with, and every audited document dated up to then. Its stock now is the same sum over all of them, also
those dated ahead. At each read the app works every day out anew from what Kingdee shows then: the stock now, and the
documents that are audited now, each with its date. -/

/-- A stock document that is audited now: the date written on it, and what it moved (out is negative). -/
structure Doc where
  date : Nat
  qty : Int

/-- KINGDEE'S BOOKS at the end of day `d`. -/
def books (start : Int) : List Doc → Nat → Int
  | [], _ => start
  | x :: docs, d => books start docs d + (if x.date ≤ d then x.qty else 0)

/-- KINGDEE'S STOCK now: every audited document has moved it, whatever its date. -/
def stockNow (start : Int) : List Doc → Int
  | [] => start
  | x :: docs => stockNow start docs + x.qty

/-- WHAT THE APP WORKS OUT for day `d` (`restatedDays`): the stock now, less every document dated after `d`. -/
def closing (now : Int) : List Doc → Nat → Int
  | [], _ => now
  | x :: docs, d => closing now docs d - (if d < x.date then x.qty else 0)

theorem closing_shift (now c : Int) (docs : List Doc) (d : Nat) :
    closing (now + c) docs d = closing now docs d + c := by
  induction docs with
  | nil => rfl
  | cons x docs ih => simp only [closing, ih]; omega

/-- THE PAST IS KINGDEE'S BOOKS. For any documents there are now, so also after one was dated back, undone or deleted:
the list is then another one, and this holds for it. -/
theorem the_past_is_kingdees_books (start : Int) (docs : List Doc) (d : Nat) :
    closing (stockNow start docs) docs d = books start docs d := by
  induction docs with
  | nil => rfl
  | cons x docs ih =>
    simp only [stockNow, closing, books, closing_shift, ih]
    split <;> split <;> omega

/-- A DOCUMENT DATED BACK changes the days from its date on, each by what it moved, and no day before it. -/
theorem dated_back_changes_the_days_from_its_date (start : Int) (docs : List Doc) (x : Doc) (d : Nat) :
    books start (x :: docs) d = if x.date ≤ d then books start docs d + x.qty else books start docs d := by
  simp only [books]
  split <;> omega

/-- So a past day cannot be written once and left: 10 in stock, 4 leave on day 1, and that is audited on day 3. Until
then the books said 10 at the end of day 2; from then on they say 6. -/
theorem a_past_day_can_change :
    books 10 [] 2 = 10 ∧ books 10 [⟨1, -4⟩] 2 = 6 := by decide

/-- Documents dated up to the first day asked for are not needed: for any day from it on they take nothing off. -/
theorem older_documents_are_not_needed (now : Int) (docs : List Doc) (first d : Nat) (from_first : first ≤ d) :
    closing now (docs.filter (fun x => decide (first < x.date))) d = closing now docs d := by
  induction docs with
  | nil => rfl
  | cons x docs ih =>
    by_cases h : first < x.date
    · simp [h, closing, ih]
    · have later : ¬ d < x.date := by omega
      simp [h, closing, ih, later]

/-- A CLOSED MONTH STAYS AS IT IS. Kingdee takes no document dated before the month it has open, so whatever comes, or is
undone, is dated from `opens` on, and no day before it changes. Such a day is final: it is Kingdee that says so, at every
read, and not a number of days. -/
theorem a_closed_day_is_final (start : Int) (docs : List Doc) (x : Doc) (opens d : Nat) (dated : opens ≤ x.date)
    (closed : d < opens) : books start (x :: docs) d = books start docs d := by
  simp only [books]
  split <;> omega

/-- What a page reads for day `n`, from the rows of its own month alone: the last row from the day the month opens up to
`n`, and nothing held where there is none. Day 0 opens the first month. -/
def readsMonth (opens : Nat → Bool) (row : Nat → Option Int) : Nat → Int
  | 0 => (row 0).getD 0
  | n + 1 => match row (n + 1) with
    | some v => v
    | none => if opens (n + 1) then 0 else readsMonth opens row n

/-- The rows after a read that works out the days from `first` on (`restatedDays`). The days before it are left as they
are. A day that has a row is put right. One that has none gets a row only where it would read wrongly without: the day a
month opens reads nothing held, any other reads what the day before it holds. -/
def restated (opens : Nat → Bool) (first : Nat) (row : Nat → Option Int) (f : Nat → Int) : Nat → Option Int
  | 0 => if 0 < first then row 0 else match row 0 with
    | some _ => some (f 0)
    | none => if f 0 = 0 then none else some (f 0)
  | n + 1 => if n + 1 < first then row (n + 1) else match row (n + 1) with
    | some _ => some (f (n + 1))
    | none => if f (n + 1) = (if opens (n + 1) then 0 else f n) then none else some (f (n + 1))

/-- EVERY DAY READS RIGHT FROM ITS OWN MONTH after a read, whatever the rows of the days it worked out said before, as
long as the days before those, which are final, read right already. So neither a read nor a page ever needs a row older
than the month it is about, however many years of rows there are. -/
theorem every_day_reads_right_from_its_month (opens : Nat → Bool) (first : Nat) (row : Nat → Option Int)
    (f : Nat → Int) (final : ∀ m, m < first → readsMonth opens row m = f m) (n : Nat) :
    readsMonth opens (restated opens first row f) n = f n := by
  induction n with
  | zero =>
    by_cases h : 0 < first
    · have was := final 0 h
      simp only [readsMonth] at was
      simp [readsMonth, restated, h, was]
    · cases r : row 0 with
      | some v => simp [readsMonth, restated, h, r]
      | none =>
        by_cases z : f 0 = 0
        · simp [readsMonth, restated, h, r, z]
        · simp [readsMonth, restated, h, r, z]
  | succ n ih =>
    by_cases h : n + 1 < first
    · have was := final (n + 1) h
      have before := final n (by omega)
      cases r : row (n + 1) with
      | some v =>
        simp only [readsMonth, r] at was
        simp [readsMonth, restated, h, r, was]
      | none =>
        by_cases o : opens (n + 1) = true
        · simp only [readsMonth, r, o, ite_true] at was
          simp [readsMonth, restated, h, r, o, was]
        · simp only [readsMonth, r, o] at was
          simp [readsMonth, restated, h, r, o, ih]
          simp at was
          omega
    · cases r : row (n + 1) with
      | some v => simp [readsMonth, restated, h, r]
      | none =>
        by_cases o : opens (n + 1) = true
        · by_cases z : f (n + 1) = 0
          · simp [readsMonth, restated, h, r, o, z]
          · simp [readsMonth, restated, h, r, o, z]
        · by_cases same : f (n + 1) = f n
          · simp [readsMonth, restated, h, r, o, same, ih]
          · simp [readsMonth, restated, h, r, o, same]

/-! ## Part 5. Every day, after any input

One product in one warehouse: what it opened with, its audited stock documents, and its open SO and PO rows. Nothing
else moves its balance. Inputs come in any order, dated any day: a document is audited, changed, dated back, dated ahead
or undone; a row is written, changed, shipped, closed, voided or opened again. After each of them every day, past, today
or ahead, is what the books and the open rows say. A balance may be below zero: these are whole numbers, not counts. -/

/-- An open SO or PO row: its date, or none, and what it still has to move (a sale is negative). -/
structure Open where
  date : Option Nat
  qty : Int

inductive Input where
  /-- A document is audited, or stands now with another date or quantity. -/
  | audit : Nat → Doc → Input
  /-- Its audit is undone, or it is voided or deleted. -/
  | undo : Nat → Input
  /-- A row is written, changed, partly shipped or opened again: this is what is open of it now. -/
  | order : Nat → Open → Input
  /-- A row has nothing open: shipped, closed or voided. -/
  | done : Nat → Input

/-- What Kingdee holds. It keeps `now` by adding and taking off as each document comes and goes. -/
structure System where
  now : Int
  docs : List (Nat × Doc)
  rows : List (Nat × Open)

def without {A : Type} (i : Nat) (all : List (Nat × A)) : List (Nat × A) := all.filter (fun one => one.1 != i)

/-- What the document `i` has moved so far. -/
def moved (i : Nat) : List (Nat × Doc) → Int
  | [] => 0
  | x :: docs => moved i docs + (if x.1 = i then x.2.qty else 0)

def System.take (s : System) : Input → System
  | .audit i x => { s with now := s.now - moved i s.docs + x.qty, docs := (i, x) :: without i s.docs }
  | .undo i => { s with now := s.now - moved i s.docs, docs := without i s.docs }
  | .order i p => { s with rows := (i, p) :: without i s.rows }
  | .done i => { s with rows := without i s.rows }

/-- The system after any inputs, from what it opened with. -/
def after (start : Int) (inputs : List Input) : System := inputs.foldl System.take ⟨start, [], []⟩

/-- What the open rows due from `today` up to day `d` move. One whose date has passed, or that has none, is not in it. -/
def due (today : Nat) : List (Nat × Open) → Nat → Int
  | [], _ => 0
  | p :: rows, d => due today rows d + match p.2.date with
    | some on => if today ≤ on ∧ on ≤ d then p.2.qty else 0
    | none => 0

/-- THE TRUTH of day `d`: what it opened with, every document dated up to then, and every open row due by then. -/
def truth (start : Int) (s : System) (today d : Nat) : Int := books start (s.docs.map (·.2)) d + due today s.rows d

/-- WHAT THE APP SHOWS, one rule for every day (`balanceOn`): the stock now, less every document dated after the day,
and with every open row due by then. -/
def shown (s : System) (today d : Nat) : Int := closing s.now (s.docs.map (·.2)) d + due today s.rows d

theorem stockNow_without (start : Int) (i : Nat) (docs : List (Nat × Doc)) :
    stockNow start ((without i docs).map (·.2)) = stockNow start (docs.map (·.2)) - moved i docs := by
  induction docs with
  | nil => simp [without, stockNow, moved]
  | cons x docs ih =>
    simp only [without] at ih
    by_cases same : x.1 = i
    · simp [without, same, stockNow, moved, ih]; omega
    · simp [without, same, stockNow, moved, ih]; omega

/-- However the inputs came, Kingdee's stock now is what it opened with and every document that stands. -/
theorem stock_now_is_the_sum (start : Int) (inputs : List Input) :
    (after start inputs).now = stockNow start ((after start inputs).docs.map (·.2)) := by
  suffices h : ∀ s : System, s.now = stockNow start (s.docs.map (·.2)) →
      (inputs.foldl System.take s).now = stockNow start ((inputs.foldl System.take s).docs.map (·.2)) from h _ rfl
  induction inputs with
  | nil => intro s h; exact h
  | cons x inputs ih =>
    intro s h
    apply ih
    cases x with
    | audit i x => simp only [System.take, List.map_cons, stockNow, stockNow_without, h]
    | undo i => simp only [System.take, stockNow_without, h]
    | order i p => exact h
    | done i => exact h

/-- EVERY DAY IS RIGHT, past, today and ahead, after any inputs in any order, however far back or ahead they are dated. -/
theorem every_day_is_right (start : Int) (inputs : List Input) (today d : Nat) :
    shown (after start inputs) today d = truth start (after start inputs) today d := by
  simp only [shown, truth, stock_now_is_the_sum start inputs, the_past_is_kingdees_books]

theorem books_perm (start : Int) (d : Nat) {one two : List Doc} (same : one.Perm two) :
    books start one d = books start two d := by
  induction same with
  | nil => rfl
  | cons x _ ih => simp only [books, ih]
  | swap x y docs => simp only [books]; omega
  | trans _ _ ih₁ ih₂ => rw [ih₁, ih₂]

theorem due_perm (today d : Nat) {one two : List (Nat × Open)} (same : one.Perm two) :
    due today one d = due today two d := by
  induction same with
  | nil => rfl
  | cons x _ ih => simp only [due, ih]
  | swap x y rows => simp only [due]; omega
  | trans _ _ ih₁ ih₂ => rw [ih₁, ih₂]

/-- WHEN AN INPUT CAME DOES NOT MATTER. Two histories that leave the same documents and the same open rows show the same
on every day. -/
theorem only_what_stands_matters (start : Int) (one two : List Input) (today d : Nat)
    (docs : (after start one).docs.Perm (after start two).docs)
    (rows : (after start one).rows.Perm (after start two).rows) :
    shown (after start one) today d = shown (after start two) today d := by
  rw [every_day_is_right, every_day_is_right]
  simp only [truth, books_perm start d (docs.map (·.2)), due_perm today d rows]

theorem closing_cons (now : Int) (x : Doc) (docs : List Doc) (d : Nat) :
    closing (now + x.qty) (x :: docs) d = closing now docs d + (if x.date ≤ d then x.qty else 0) := by
  simp only [closing, closing_shift]
  split <;> split <;> omega

theorem moved_none (i : Nat) (docs : List (Nat × Doc)) (new : ∀ x ∈ docs, x.1 ≠ i) : moved i docs = 0 := by
  induction docs with
  | nil => rfl
  | cons x docs ih =>
    have h := new x (by simp)
    simp [moved, h, ih (fun y hy => new y (by simp [hy]))]

theorem without_none {A : Type} (i : Nat) (all : List (Nat × A)) (new : ∀ x ∈ all, x.1 ≠ i) : without i all = all := by
  simp only [without, List.filter_eq_self]
  intro x h
  simp [new x h]

/-- A NEW DOCUMENT moves the days from its own date on, each by what it moved, and no other day. So one dated back puts
right every day since its date, and one dated ahead leaves today as it was. -/
theorem a_document_moves_the_days_from_its_date (s : System) (i : Nat) (x : Doc) (today d : Nat)
    (new : ∀ y ∈ s.docs, y.1 ≠ i) :
    shown (s.take (.audit i x)) today d = shown s today d + (if x.date ≤ d then x.qty else 0) := by
  simp only [shown, System.take, moved_none i s.docs new, without_none i s.docs new, List.map_cons, Int.sub_zero,
    closing_cons]
  omega

theorem due_cons (today d i on : Nat) (q : Int) (rows : List (Nat × Open)) :
    due today ((i, ⟨some on, q⟩) :: rows) d = due today rows d + (if today ≤ on ∧ on ≤ d then q else 0) := rfl

/-- A DELIVERY LEAVES, dated `a`, for a row due on `b`. From the later of the two on, no day changes: the goods are gone,
and so is the row. Dated before `b`, only the days in between are lower. -/
theorem a_delivery_ends_its_row (s : System) (i j a b : Nat) (q : Int) (rows : List (Nat × Open)) (today d : Nat)
    (new : ∀ y ∈ s.docs, y.1 ≠ i) (row : s.rows = (j, ⟨some b, -q⟩) :: rows) (others : ∀ y ∈ rows, y.1 ≠ j)
    (ahead : today ≤ b) :
    shown ((s.take (.audit i ⟨a, -q⟩)).take (.done j)) today d
      = shown s today d + (if a ≤ d then -q else 0) + (if b ≤ d then q else 0) := by
  have h := a_document_moves_the_days_from_its_date s i ⟨a, -q⟩ today d new
  have gone : without j s.rows = rows := by
    rw [row]
    have := without_none j rows others
    simp only [without] at this ⊢
    simp [this]
  simp only [shown, System.take, row, due_cons] at h ⊢
  simp only [ahead, true_and] at h ⊢
  split at h <;> split at h <;> simp_all <;> omega

/-- What the documents dated on day `d` moved. -/
def on (docs : List Doc) (d : Nat) : Int :=
  match docs with
  | [] => 0
  | x :: docs => on docs d + (if x.date = d then x.qty else 0)

theorem closing_next (now : Int) (docs : List Doc) (d : Nat) :
    closing now docs (d + 1) = closing now docs d + on docs (d + 1) := by
  induction docs with
  | nil => simp [closing, on]
  | cons x docs ih =>
    simp only [closing, on, ih]
    split <;> split <;> split <;> omega

/-- What the open rows due on day `d` move. -/
def dueOn (today : Nat) (rows : List (Nat × Open)) (d : Nat) : Int :=
  match rows with
  | [] => 0
  | p :: rows => dueOn today rows d + match p.2.date with
    | some at_ => if today ≤ at_ ∧ at_ = d then p.2.qty else 0
    | none => 0

theorem due_next (today : Nat) (rows : List (Nat × Open)) (d : Nat) :
    due today rows (d + 1) = due today rows d + dueOn today rows (d + 1) := by
  induction rows with
  | nil => simp [due, dueOn]
  | cons p rows ih =>
    simp only [due, dueOn, ih]
    split
    · split <;> split <;> split <;> omega
    · omega

/-- THE DAYS ADD UP, across today too: a day is the day before it, and what is dated on it. -/
theorem the_days_add_up (s : System) (today d : Nat) :
    shown s today (d + 1) = shown s today d + on (s.docs.map (·.2)) (d + 1) + dueOn today s.rows (d + 1) := by
  simp only [shown, closing_next, due_next]
  omega

theorem due_before_today (today d : Nat) (rows : List (Nat × Open)) (past : d < today) : due today rows d = 0 := by
  induction rows with
  | nil => rfl
  | cons p rows ih =>
    simp only [due, ih]
    split
    · split <;> omega
    · rfl

/-- A PAST DAY IS THE BOOKS ALONE, whatever is planned, and it is the same whatever day it is asked on: that time passes
changes no day that has passed. -/
theorem time_changes_no_past_day (s : System) (today later d : Nat) (past : d < today) (on : today ≤ later) :
    shown s later d = shown s today d := by
  simp only [shown, due_before_today today d s.rows past, due_before_today later d s.rows (by omega)]

/-- MIDNIGHT. When a day has ended, each later day is as it was but for the rows due on the day that ended and still open:
they are late now, and counted no more. -/
theorem midnight_drops_only_what_is_late (s : System) (today d : Nat) (ahead : today < d) :
    shown s (today + 1) d = shown s today d - dueOn today s.rows today := by
  have h : ∀ rows : List (Nat × Open), due (today + 1) rows d = due today rows d - dueOn today rows today := by
    intro rows
    induction rows with
    | nil => rfl
    | cons p rows ih =>
      simp only [due, dueOn, ih]
      split
      · split <;> split <;> split <;> omega
      · omega
  simp only [shown, h]
  omega

/-- The open rows that count, those whose date has passed, and those with no date. -/
def late (today : Nat) : List (Nat × Open) → Int
  | [] => 0
  | p :: rows => late today rows + match p.2.date with
    | some at_ => if at_ < today then p.2.qty else 0
    | none => 0
def undated : List (Nat × Open) → Int
  | [] => 0
  | p :: rows => undated rows + match p.2.date with
    | some _ => 0
    | none => p.2.qty
def allOpen : List (Nat × Open) → Int
  | [] => 0
  | p :: rows => allOpen rows + p.2.qty

/-- NOTHING IS LOST. Every open row is counted on its day, or is late, or has no date: the three add up to all of them. -/
theorem nothing_is_lost (today last : Nat) (rows : List (Nat × Open))
    (reach : ∀ p ∈ rows, ∀ at_, p.2.date = some at_ → at_ ≤ last) :
    due today rows last + late today rows + undated rows = allOpen rows := by
  induction rows with
  | nil => rfl
  | cons p rows ih =>
    have h := ih (fun q hq => reach q (by simp [hq]))
    have r := reach p (by simp)
    simp only [due, late, undated, allOpen]
    split
    · rename_i at_ e
      have := r at_ e
      split <;> split <;> omega
    · omega

/-- What the app keeps of the documents dated ahead (`datedAhead`): the closing of the day, and of the last day any is
dated, which is the stock now. Their difference is what those documents have moved before their day. -/
theorem dated_ahead_is_added_back (now : Int) (docs : List Doc) (d last : Nat) (reach : ∀ x ∈ docs, x.date ≤ last) :
    closing now docs d = now + (closing now docs d - closing now docs last) := by
  have h : closing now docs last = now := by
    induction docs with
    | nil => rfl
    | cons x docs ih =>
      have r := reach x (by simp)
      have : ¬ last < x.date := by omega
      simp [closing, this, ih (fun y hy => reach y (by simp [hy]))]
  omega

/-- A sale from today on: its day, what is open of it, and how much of that is reserved. -/
structure Sale where
  date : Nat
  qty : Int
  reserved : Int

def soldBy (sales : List Sale) (d : Nat) : Int :=
  match sales with | [] => 0 | x :: sales => soldBy sales d + (if x.date ≤ d then x.qty else 0)
def restBy (sales : List Sale) (d : Nat) : Int :=
  match sales with | [] => 0 | x :: sales => restBy sales d + (if x.date ≤ d then x.qty - x.reserved else 0)
def allReserved : List Sale → Int
  | [] => 0 | x :: sales => allReserved sales + x.reserved
def reservedAfter (sales : List Sale) (d : Nat) : Int :=
  match sales with | [] => 0 | x :: sales => reservedAfter sales d + (if d < x.date then x.reserved else 0)

/-- WHAT IS LEFT FROM TODAY ON (`leftBy`) takes reserved goods off at once, not on the day they leave. It is the balance
less what is reserved for later days, so on and after the last reserved delivery the two are one. -/
theorem left_is_the_balance_less_what_is_reserved_for_later (stock coming : Int) (sales : List Sale) (d : Nat) :
    stock - allReserved sales + coming - restBy sales d = (stock + coming - soldBy sales d) - reservedAfter sales d := by
  induction sales with
  | nil => simp [allReserved, restBy, soldBy, reservedAfter]
  | cons x sales ih =>
    simp only [allReserved, restBy, soldBy, reservedAfter]
    split <;> split <;> omega

/-- A PAST DAY CAN BE BELOW ZERO. 3 on day 6, 7 come in on day 8, 10 now on day 10. A delivery of 4 dated day 6 is audited:
days 6 and 7 say -1, and from day 8 on they say 6. -/
theorem a_past_day_can_be_below_zero :
    [5, 6, 7, 8, 9, 10].map (shown (after 3 [.audit 1 ⟨8, 7⟩, .audit 2 ⟨6, -4⟩]) 10) = [3, -1, -1, 6, 6, 6] := by decide

/-! Every statement above depends only on the standard axioms, and none on `sorry`. -/

#print axioms reserve_is_safe
#print axioms a_do_can_wait
#print axioms regions_add_up
#print axioms new_order_touches_only_later
#print axioms ok_is_a_prefix
#print axioms reserving_spares_later
#print axioms all_ok_if_last_is
#print axioms coalescing_loses_nothing
#print axioms every_page_agrees
#print axioms only_its_products_matter
#print axioms a_change_elsewhere_moves_nothing
#print axioms preview_is_what_commit_shows
#print axioms the_past_is_kingdees_books
#print axioms dated_back_changes_the_days_from_its_date
#print axioms a_past_day_can_change
#print axioms older_documents_are_not_needed
#print axioms a_closed_day_is_final
#print axioms every_day_reads_right_from_its_month
#print axioms every_day_is_right
#print axioms only_what_stands_matters
#print axioms a_document_moves_the_days_from_its_date
#print axioms a_delivery_ends_its_row
#print axioms the_days_add_up
#print axioms time_changes_no_past_day
#print axioms midnight_drops_only_what_is_late
#print axioms nothing_is_lost
#print axioms dated_ahead_is_added_back
#print axioms left_is_the_balance_less_what_is_reserved_for_later
#print axioms a_past_day_can_be_below_zero
