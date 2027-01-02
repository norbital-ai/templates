/-!
# The core of every closed system (0007-corrections-and-integrity.md)

One machine for payroll, commission and the stock projection. It holds the records as they stand and what closed runs
have paid. `due` is what a month should come to: ANY function of the records. Nothing below knows a law, a rate, a
ceiling or a rounding rule, so nothing below changes when one of them does.

Amounts are whole cents. Months are numbered in the order they close. `K` is one line of one person.

Check it: `lean 0007-proof.lean`. No library, and nothing assumed: the last lines print what each theorem rests on.
-/
namespace ClosedSystem

variable {R K : Type}

/-! ## 1. The machine -/

/-- The records, how many months are closed (`0 .. closed-1`), and what closed runs paid for each month and line. -/
structure State (R K : Type) where
  records : R
  closed : Nat
  paid : Nat → K → Int

/-- Everything anyone can do. `seen` is what the closing run was worked out on: it may be out of date. -/
inductive Act (R : Type) where
  | edit (now : R)
  | draft
  | dropDraft
  | close (seen : R)

/-- What the next run pays for month `m`: what it should come to, less what was paid for it. -/
def line (due : R → Nat → K → Int) (s : State R K) (seen : R) (m : Nat) (k : K) : Int :=
  due seen m k - s.paid m k

/-- A draft changes nothing. A close pays its own month and the difference of every month before it. -/
def step (due : R → Nat → K → Int) (s : State R K) : Act R → State R K
  | .edit now => { s with records := now }
  | .draft => s
  | .dropDraft => s
  | .close seen =>
    { s with
      closed := s.closed + 1
      paid := fun m k => if m ≤ s.closed then s.paid m k + line due s seen m k else s.paid m k }

def start (r : R) : State R K := { records := r, closed := 0, paid := fun _ _ => 0 }
def run (due : R → Nat → K → Int) (s : State R K) (acts : List (Act R)) : State R K :=
  acts.foldl (step due) s

/-! ## 2. Every closed month has been paid what it should come to -/

/-- From ANY state, however wrong, one close puts every closed month right. -/
theorem close_settles (due : R → Nat → K → Int) (s : State R K) (seen : R) (m : Nat) (k : K)
    (h : m < (step due s (.close seen)).closed) :
    (step due s (.close seen)).paid m k = due seen m k := by
  simp only [step] at h ⊢
  have h' : m ≤ s.closed := Nat.lt_succ_iff.mp h
  simp only [h', ite_true, line]
  omega

/-- Nothing is ever paid for a month that is not closed: a draft pays nothing, and neither does deleting one. -/
theorem open_months_unpaid (due : R → Nat → K → Int) (r : R) (acts : List (Act R)) :
    ∀ m k, (run due (start r) acts).closed ≤ m → (run due (start r) acts).paid m k = 0 := by
  suffices ∀ s : State R K, (∀ m k, s.closed ≤ m → s.paid m k = 0) →
      ∀ m k, (run due s acts).closed ≤ m → (run due s acts).paid m k = 0 from
    this (start r) (fun _ _ _ => rfl)
  induction acts with
  | nil => intro s h; exact h
  | cons a rest ih =>
    intro s h
    refine ih (step due s a) ?_
    cases a with
    | edit now => exact h
    | draft => exact h
    | dropDraft => exact h
    | close seen =>
      intro m k hm
      simp only [step] at hm ⊢
      have : ¬ m ≤ s.closed := by omega
      simp only [this, ite_false]
      exact h m k (by omega)

/-- **The guarantee.** After any edits, drafts, deletions and closes, in any order, on records up to date or not, a close
on the records as they stand leaves every closed month paid exactly what those records say. -/
theorem always_right (due : R → Nat → K → Int) (r : R) (acts : List (Act R)) :
    let s := run due (start r) acts
    let after := step due s (.close s.records)
    ∀ m k, m < after.closed → after.paid m k = due after.records m k :=
  fun m k h => close_settles due _ _ m k h

/-- **As if it had never been wrong.** Two histories that closed as many months and end on the same records have paid the
same, line by line, whatever was wrong on the way and whenever it was put right. -/
theorem never_wrong (due : R → Nat → K → Int) (r₁ r₂ now : R) (one two : List (Act R))
    (same : (run due (start r₁) one).closed = (run due (start (K := K) r₂) two).closed) :
    (step due (run due (start r₁) one) (.close now)).paid
      = (step due (run due (start r₂) two) (.close now)).paid := by
  funext m k
  by_cases h : m ≤ (run due (start (K := K) r₁) one).closed
  · rw [close_settles due _ now m k (Nat.lt_succ_iff.mpr h),
        close_settles due _ now m k (Nat.lt_succ_iff.mpr (same ▸ h))]
  · have h₁ := open_months_unpaid (K := K) due r₁ one m k (by omega)
    have h₂ := open_months_unpaid (K := K) due r₂ two m k (by omega)
    have h' : ¬ m ≤ (run due (start (K := K) r₂) two).closed := same ▸ h
    simp only [step, h, h', ite_false, h₁, h₂]

/-! ## 3. Drafts ahead: next month can be prepared before this one is closed -/

/-- Closing one month and then the next on the same records leaves nothing to correct: the second pays its own month
alone. So a draft of a later month, made while an earlier one is open, shows what it will pay. -/
theorem draft_ahead (due : R → Nat → K → Int) (s : State R K) (now : R) (m : Nat) (k : K) (h : m ≤ s.closed) :
    line due (step due s (.close now)) now m k = 0 := by
  have := close_settles due s now m k (Nat.lt_succ_iff.mpr h)
  simp only [line, this]
  omega

/-! ## 4. The money: never below zero, and nothing lost -/

/-- What one person has been handed, and what they still owe (zero or below), after runs that came to `nets`. -/
def hand : Int × Int → List Int → Int × Int
  | held, [] => held
  | (handed, owes), net :: rest => hand (handed + max 0 (owes + net), min 0 (owes + net)) rest

/-- What was handed over plus what is still owed is what the runs came to, however often a run came out below zero. -/
theorem nothing_lost (nets : List Int) : ∀ handed owes : Int,
    (hand (handed, owes) nets).1 + (hand (handed, owes) nets).2 = handed + owes + nets.sum := by
  induction nets with
  | nil => intro a b; simp [hand]
  | cons n rest ih => intro a b; simp only [hand, ih, List.sum_cons]; omega

/-- A payslip never takes money: what has been handed over only grows, and what is carried is never the company's debt. -/
theorem never_below_zero (nets : List Int) : ∀ handed owes : Int, owes ≤ 0 →
    handed ≤ (hand (handed, owes) nets).1 ∧ (hand (handed, owes) nets).2 ≤ 0 := by
  induction nets with
  | nil => intro a b h; exact ⟨Int.le_refl _, h⟩
  | cons n rest ih =>
    intro a b _
    have := ih (a + max 0 (b + n)) (min 0 (b + n)) (by omega)
    exact ⟨by simp only [hand]; omega, this.2⟩

/-! ## 5. A charge made on what is handed over in the month (Malaysia's SOCSO)

Pay is corrected as above. This charge is due on the wages a month's own run handed over, corrections of earlier months
among them. That sum is a fact once the month is closed. So the charge can still be corrected when the person's own facts
were wrong, and a wage is never charged in two months. -/

def sumTo (f : Nat → Int) : Nat → Int
  | 0 => 0
  | n + 1 => sumTo f n + f n
theorem sumTo_add (f g : Nat → Int) (n : Nat) : sumTo (fun i => f i + g i) n = sumTo f n + sumTo g n := by
  induction n with
  | zero => rfl
  | succ n ih => simp only [sumTo, ih]; omega
theorem sumTo_congr (f g : Nat → Int) (n : Nat) (h : ∀ i, i < n → f i = g i) : sumTo f n = sumTo g n := by
  induction n with
  | zero => rfl
  | succ n ih => simp only [sumTo, h n (by omega), ih (fun i hi => h i (by omega))]

/-- The machine above, with the wages each month's run handed over and what was charged on them. -/
structure Charged (R K : Type) where
  pay : State R K
  handed : Nat → K → Int
  charged : Nat → K → Int

/-- The wages of a run: its own month, and every difference it carries. -/
def wages (due : R → Nat → K → Int) (s : State R K) (seen : R) (k : K) : Int :=
  sumTo (fun m => line due s seen m k) (s.closed + 1)

/-- `charge` is ANY rule on the records and the wages handed over in the month. -/
def stepCharged (due : R → Nat → K → Int) (charge : R → Nat → Int → K → Int) (s : Charged R K) : Act R → Charged R K
  | .close seen =>
    let handed := fun m k => if m = s.pay.closed then wages due s.pay seen k else s.handed m k
    { pay := step due s.pay (.close seen)
      handed := handed
      charged := fun m k =>
        if m ≤ s.pay.closed then s.charged m k + (charge seen m (handed m k) k - s.charged m k) else s.charged m k }
  | act => { s with pay := step due s.pay act }

/-- After a close, every closed month has been charged what the rule says on the wages that month handed over. -/
theorem charge_settles (due : R → Nat → K → Int) (charge : R → Nat → Int → K → Int) (s : Charged R K) (seen : R)
    (m : Nat) (k : K) (h : m < (stepCharged due charge s (.close seen)).pay.closed) :
    let after := stepCharged due charge s (.close seen)
    after.charged m k = charge seen m (after.handed m k) k := by
  simp only [stepCharged, step] at h ⊢
  have h' : m ≤ s.pay.closed := Nat.lt_succ_iff.mp h
  simp only [h', ite_true]
  omega

/-- What a closed month handed over never changes again. -/
theorem handed_stands (due : R → Nat → K → Int) (charge : R → Nat → Int → K → Int) (s : Charged R K) (act : Act R)
    (m : Nat) (k : K) (h : m < s.pay.closed) : (stepCharged due charge s act).handed m k = s.handed m k := by
  cases act with
  | close seen =>
    have : m ≠ s.pay.closed := by omega
    simp only [stepCharged, this, ite_false]
  | edit now => rfl
  | draft => rfl
  | dropDraft => rfl

/-- One run's wages are exactly what the total paid grows by. -/
theorem wages_are_growth (due : R → Nat → K → Int) (s : State R K) (seen : R) (k : K) (unpaid : s.paid s.closed k = 0) :
    sumTo (fun m => (step due s (.close seen)).paid m k) (s.closed + 1)
      = sumTo (fun m => s.paid m k) s.closed + wages due s seen k := by
  have h : sumTo (fun m => (step due s (.close seen)).paid m k) (s.closed + 1)
      = sumTo (fun m => s.paid m k + line due s seen m k) (s.closed + 1) :=
    sumTo_congr _ _ _ (fun i hi => by
      have : i ≤ s.closed := by omega
      simp only [step, this, ite_true])
  rw [h, sumTo_add]
  simp only [wages, sumTo, unpaid]
  omega

/-- **Every cent is charged in one month and no other.** After any history, the wages of all closed months together are
everything that has been paid. -/
theorem charged_once (due : R → Nat → K → Int) (charge : R → Nat → Int → K → Int) (r : R) (acts : List (Act R)) :
    let s := acts.foldl (stepCharged due charge) { pay := start r, handed := fun _ _ => 0, charged := fun _ _ => 0 }
    ∀ k, sumTo (fun m => s.handed m k) s.pay.closed = sumTo (fun m => s.pay.paid m k) s.pay.closed := by
  suffices ∀ s : Charged R K, (∀ m k, s.pay.closed ≤ m → s.pay.paid m k = 0) →
      (∀ k, sumTo (fun m => s.handed m k) s.pay.closed = sumTo (fun m => s.pay.paid m k) s.pay.closed) →
      ∀ k, sumTo (fun m => (acts.foldl (stepCharged due charge) s).handed m k) (acts.foldl (stepCharged due charge) s).pay.closed
        = sumTo (fun m => (acts.foldl (stepCharged due charge) s).pay.paid m k) (acts.foldl (stepCharged due charge) s).pay.closed from
    this _ (fun _ _ _ => rfl) (fun _ => rfl)
  induction acts with
  | nil => intro s _ h; exact h
  | cons a rest ih =>
    intro s open_ h
    refine ih (stepCharged due charge s a) ?_ ?_
    · cases a with
      | edit now => exact open_
      | draft => exact open_
      | dropDraft => exact open_
      | close seen =>
        intro m k hm
        simp only [stepCharged, step] at hm ⊢
        have : ¬ m ≤ s.pay.closed := by omega
        simp only [this, ite_false]
        exact open_ m k (by omega)
    · cases a with
      | edit now => exact h
      | draft => exact h
      | dropDraft => exact h
      | close seen =>
        intro k
        have grow := wages_are_growth due s.pay seen k (open_ s.pay.closed k (Nat.le_refl _))
        have same : sumTo (fun m => (stepCharged due charge s (.close seen)).handed m k) s.pay.closed
            = sumTo (fun m => s.handed m k) s.pay.closed :=
          sumTo_congr _ _ _ (fun i hi => handed_stands due charge s (.close seen) i k hi)
        have own : (stepCharged due charge s (.close seen)).handed s.pay.closed k = wages due s.pay seen k := by
          simp only [stepCharged, ite_true]
        have closed_ : (stepCharged due charge s (.close seen)).pay.closed = s.pay.closed + 1 := rfl
        have pay_ : (stepCharged due charge s (.close seen)).pay = step due s.pay (.close seen) := rfl
        rw [closed_, pay_, grow]
        simp only [sumTo] at *
        rw [same, own, h k]

/-! ## 6. Months that depend on the ones before (year-to-date tax, monthly ceilings, stock day by day) -/

/-- Each month is worked out from its own facts and what the months before it left behind. -/
def forward {S E : Type} (next : S → E → S) (zero : S) (facts : Nat → E) : Nat → S
  | 0 => zero
  | n + 1 => next (forward next zero facts n) (facts n)
/-- A change to one month's facts moves that month and later ones only: rechecking may begin at the earliest change. -/
theorem earlier_months_stand {S E : Type} (next : S → E → S) (zero : S) (a b : Nat → E) (n : Nat)
    (h : ∀ i, i < n → a i = b i) : forward next zero a n = forward next zero b n := by
  induction n with
  | zero => rfl
  | succ n ih => simp only [forward, ih (fun i hi => h i (by omega)), h n (by omega)]

/-! ## 7. Marks may save time, and must be complete -/

/-- A close that looks again only at the months `marked`, and pays its own. -/
def closeMarked (due : R → Nat → K → Int) (s : State R K) (seen : R) (marked : Nat → Bool) : State R K :=
  { s with
    closed := s.closed + 1
    paid := fun m k =>
      if m = s.closed ∨ (m < s.closed ∧ marked m = true) then s.paid m k + line due s seen m k else s.paid m k }
/-- With every changed month marked, it is the full close. -/
theorem marks_enough (due : R → Nat → K → Int) (s : State R K) (seen : R) (marked : Nat → Bool)
    (complete : ∀ m k, m < s.closed → marked m = false → due seen m k = s.paid m k) :
    closeMarked due s seen marked = step due s (.close seen) := by
  simp only [closeMarked, step, State.mk.injEq, true_and]
  funext m k
  by_cases own : m = s.closed
  · simp [own]
  · by_cases lt : m < s.closed
    · cases hm : marked m with
      | true => simp [lt, Nat.le_of_lt lt]
      | false =>
        have := complete m k lt hm
        simp only [own, false_or, Bool.false_eq_true, and_false, ite_false, Nat.le_of_lt lt, ite_true, line]
        omega
    · have : ¬ m ≤ s.closed := by omega
      simp [own, lt, this]
/-- One changed month without a mark stays wrong, and nothing says so. So none is marked: a run works out every month. -/
theorem missed_mark_stays_wrong (due : R → Nat → K → Int) (s : State R K) (seen : R) (marked : Nat → Bool)
    (m : Nat) (k : K) (h : m < s.closed) (missed : marked m = false) (changed : due seen m k ≠ s.paid m k) :
    (closeMarked due s seen marked).paid m k ≠ due seen m k := by
  have own : m ≠ s.closed := by omega
  simp only [closeMarked, own, false_or, missed, Bool.false_eq_true, and_false, ite_false]
  exact fun e => changed e.symm

/-! ## 8. What must be guarded: two closes at once -/

/-- A close worked out before another close was saved, and saved after it. -/
def closeOver (due : R → Nat → K → Int) (read now : State R K) (seen : R) (m : Nat) (k : K) : Int :=
  now.paid m k + line due read seen m k
/-- It pays the same difference twice. Out-of-date RECORDS heal at the next close; an out-of-date PAID record must be
refused by the database. -/
theorem two_closes_pay_twice (due : R → Nat → K → Int) (s : State R K) (seen : R) (m : Nat) (k : K)
    (h : m ≤ s.closed) :
    closeOver due s (step due s (.close seen)) seen m k = due seen m k + line due s seen m k := by
  simp only [closeOver, close_settles due s seen m k (Nat.lt_succ_iff.mpr h)]

/-! ## 9. Impact is the same subtraction -/

/-- What a change does: the answer with it, less the answer without. A correction is the impact of everything that
changed since a month was paid, with the "before" frozen instead of worked out. -/
def impact (due : R → Nat → K → Int) (was becomes : R) (m : Nat) (k : K) : Int := due becomes m k - due was m k
theorem impacts_add_up (due : R → Nat → K → Int) (a b c : R) (m : Nat) (k : K) :
    impact due a c m k = impact due a b m k + impact due b c m k := by
  simp only [impact]; omega
theorem correction_is_impact (due : R → Nat → K → Int) (s : State R K) (then_ now : R) (m : Nat) (k : K)
    (h : m ≤ s.closed) : line due (step due s (.close then_)) now m k = impact due then_ now m k := by
  simp only [line, impact, close_settles due s then_ m k (Nat.lt_succ_iff.mpr h)]

end ClosedSystem

#print axioms ClosedSystem.always_right
#print axioms ClosedSystem.never_wrong
#print axioms ClosedSystem.draft_ahead
#print axioms ClosedSystem.nothing_lost
#print axioms ClosedSystem.never_below_zero
#print axioms ClosedSystem.charge_settles
#print axioms ClosedSystem.handed_stands
#print axioms ClosedSystem.charged_once
#print axioms ClosedSystem.earlier_months_stand
#print axioms ClosedSystem.marks_enough
#print axioms ClosedSystem.missed_mark_stays_wrong
#print axioms ClosedSystem.two_closes_pay_twice
#print axioms ClosedSystem.correction_is_impact
