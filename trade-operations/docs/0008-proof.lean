/-
Stock projection and reservation (0008-stock-projection-and-reservation.md): what is reserved is never more than the
stock, and a change pushes down only the deliveries it names.

Part 1 is one product in one region, where reservations live. Part 2 is the product over all regions, where the
projection lives. Part 3 is the impact of one order, live while it is written. Part 4 is the days that have passed: what
the app says of them is what Kingdee's books say, also after a document is dated back. Check it with:  lean 0008-proof.lean
It prints the axioms the main statements rest on. Any error means a statement is not proven.
-/

/-! ## Part 1. Reservations

One region. `stock` is Kingdee's figure there, the only count of goods: a DO counts once it is audited. `reserved` is
everything reserved there. `today` is what is due today there and not reserved. A delivery whose date has passed is in
neither: it holds nothing and wants nothing until it has a new date.
Available = stock - reserved - today.

Kingdee's own lock keeps the same statements lot by lot: read `stock` as what a lot holds and `reserved` as what is
locked on it. -/

/-- DIRECTIVE 1. A reservation is allowed only within Available, so what is reserved never passes the stock. -/
theorem reserve_is_safe (stock reserved today x : Nat) (safe : reserved ≤ stock)
    (fits : x ≤ stock - reserved - today) : reserved + x ≤ stock := by
  omega

/-- A reservation never takes what today's deliveries need. -/
theorem reserve_leaves_today (stock reserved today x : Nat) (covered : reserved + today ≤ stock)
    (fits : x ≤ stock - reserved - today) : (reserved + x) + today ≤ stock := by
  omega

/-- GIVE, inside one region. Moving `x` from one delivery's reservation to another's needs nothing Available: the total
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

/-- THE REGIONS ADD UP. If no region has more reserved than it has in stock, neither has the product as a whole, so
the projection never starts below zero. -/
theorem regions_add_up (stock₁ stock₂ reserved₁ reserved₂ : Nat) (one : reserved₁ ≤ stock₁)
    (two : reserved₂ ≤ stock₂) : reserved₁ + reserved₂ ≤ stock₁ + stock₂ := by
  omega

/-- A MOVE between regions out of goods nobody reserved there leaves every reservation with its goods. -/
theorem move_is_safe (stock reserved y : Nat) (free : y ≤ stock - reserved) (safe : reserved ≤ stock) :
    reserved ≤ stock - y := by
  omega

/-! ## Part 2. The projection

One product, all regions together. The deliveries stand in one list, by date, then by when they were placed, each with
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

One product in one region. Kingdee's books go by the date written on a document: what was there at the end of a day is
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

/-- What a page reads for day `n`: the day's row, or else what the day before it says. -/
def reads (row : Nat → Option Int) : Nat → Option Int
  | 0 => row 0
  | n + 1 => match row (n + 1) with
    | some v => some v
    | none => reads row n

/-- The rows after a read. Where a day has a row it is put right. Where it has none, it gets one only if it ended other
than the day before it. Days that say the right thing already are not written. -/
def corrected (row : Nat → Option Int) (f : Nat → Int) : Nat → Option Int
  | 0 => some (f 0)
  | n + 1 => match row (n + 1) with
    | some _ => some (f (n + 1))
    | none => if f (n + 1) = f n then none else some (f (n + 1))

/-- EVERY DAY READS RIGHT after a read, whatever the rows said before it. -/
theorem every_day_reads_right (row : Nat → Option Int) (f : Nat → Int) (n : Nat) :
    reads (corrected row f) n = some (f n) := by
  induction n with
  | zero => rfl
  | succ n ih =>
    cases h : row (n + 1) with
    | some v => simp [reads, corrected, h]
    | none =>
      by_cases same : f (n + 1) = f n
      · simp [reads, corrected, h, same, ih]
      · simp [reads, corrected, h, same]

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
#print axioms every_day_reads_right
