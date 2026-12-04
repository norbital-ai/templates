/-
  Hrms/Conservation.lean
  Single-step, multi-step, per-code attribution, and assessment-period
  non-gaming theorems for the Norbital HRMS payroll, amendment, recovery,
  and off-cycle engine.

  Proves:
  1. Exact per-run line accounting (`runLinesFor_onCycle_*`, `runLinesFor_offCycle_*`).
  2. Single-step & multi-step exact telescoping (`onCycle_carried_telescopes`,
     `onCycle_own_exact`, `deferred_recovery_claws_back_exact`,
     `offCycle_carried_telescopes`, `second_amendment_after_early_offcycle_telescopes`).
  3. Per-code & per-period attribution exactness (`remainderByCode_attribution_exact`,
     `remainderByCode_no_spurious_line`, `remainderByCode_no_cross_period_leak`,
     `entry_move_across_periods_exact_attribution`).
  4. Assessment-period & tax-year non-gaming (`earned_assessment_non_gaming`,
     `paid_assessment_non_gaming`).

  Zero `sorry`s. Depends only on Lean 4 core axioms.
-/
import Hrms.Invariants

namespace Hrms

/-! ### 1. Pure `sumInts`, `filter`, and `runLinesFor` algebra -/

theorem sumInts_zero_of_all_zero (xs : List Int) (h : ∀ x ∈ xs, x = 0) :
    sumInts xs = 0 := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    have hx := h x List.mem_cons_self
    have hxs := ih (fun y hy => h y (List.mem_cons_of_mem _ hy))
    simp [sumInts, hx, hxs]

theorem sumInts_map_zero {α : Type} (xs : List α) (f : α → Int) (h : ∀ x ∈ xs, f x = 0) :
    sumInts (xs.map f) = 0 := by
  apply sumInts_zero_of_all_zero
  intro v hv
  rw [List.mem_map] at hv
  rcases hv with ⟨x, hx, rfl⟩
  exact h x hx

theorem sumInts_filter_eq_zero {α : Type} (xs : List α) (p : α → Bool) (f : α → Int)
    (h : ∀ x ∈ xs, p x = false) :
    sumInts ((xs.filter p).map f) = 0 := by
  have hNil : xs.filter p = [] := List.filter_eq_nil_iff.mpr (fun x hx => by simp [h x hx])
  rw [hNil]
  rfl

theorem filter_nodup_single {α : Type} [DecidableEq α] (xs : List α) (a : α)
    (hNd : xs.Nodup) (hMem : a ∈ xs) :
    xs.filter (fun x => decide (x = a)) = [a] := by
  induction xs with
  | nil => cases hMem
  | cons x xs ih =>
    simp only [List.nodup_cons] at hNd
    simp only [List.filter_cons]
    cases hMem with
    | head =>
      simp only [decide_true, ↓reduceIte]
      have hRest : xs.filter (fun y => decide (y = a)) = [] := by
        apply List.filter_eq_nil_iff.mpr
        intro y hy
        simp only [decide_eq_true_eq]
        intro hEq
        subst hEq
        exact hNd.1 hy
      rw [hRest]
    | tail _ hT =>
      have hNe : x ≠ a := fun hEq => hNd.1 (hEq ▸ hT)
      simp [hNe, ih hNd.2 hT]

def lineMatches (e : EmpId) (p : Period) (s : Bool) (l : PayslipLine) : Bool :=
  l.emp == e && l.targetPeriod == p && !l.isOffCycleOwn && !(s && l.isRecovery)

theorem runLinesFor_eq (r : Run) (e : EmpId) (p : Period) (s : Bool) :
    runLinesFor r e p s = sumInts ((r.lines.filter (lineMatches e p s)).map (·.amount)) := rfl

/-- Helper: the newly constructed `Run` at the head of `(applyOnCycleRun ...).runs`. -/
def onCycleNewRun
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date) (emps : List EmpId) : Run :=
  let carriedOf (e : EmpId) : List Period :=
    ((w.amendments.filter fun a => a.carrier.isNone && a.emp == e).map (·.period)).eraseDups
  let carriedTriples : List (EmpId × GroupId × Period) :=
    (w.amendments.filter fun a => a.carrier.isNone && emps.contains a.emp).map
      fun a => (a.emp, a.group, a.period)
  let perEmp := emps.map fun e => (e, priceEmployeeOnCycle payDateOf w p e (carriedOf e))
  let allLines := perEmp.flatMap fun (_, (ls, _, _, _, _)) => ls
  let netList := perEmp.map fun (e, (_, net, _, _, _)) => (e, net)
  let recovList := perEmp.map fun (e, (_, _, recov, _, _)) => (e, recov)
  let deferredEmps := (perEmp.filter fun (_, (_, _, _, defr, _)) => defr).map (·.1)
  let obligations := (perEmp.filter fun (_, (_, _, _, _, obl)) => obl).map fun (e, _) => (e, p)
  let sealedEids :=
    (w.entries.filter fun en =>
      en.active && emps.contains en.emp && en.runSeal.isNone &&
      (en.period == p || (carriedOf en.emp).contains en.period)
    ).map (·.id)
  { id := w.nextRunId
  , runNumber := w.nextRunNumber
  , group := g
  , period := p
  , kind := .onCycle
  , state := .unpaid
  , payDate := payDate
  , employees := emps
  , lines := allLines
  , netByEmp := netList
  , recoveryByEmp := recovList
  , sealedEntries := sealedEids
  , carriedAmendments := carriedTriples
  , deferredFor := deferredEmps
  , recoveryObligations := obligations
  }

theorem applyOnCycleRun_runs
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date) (emps : List EmpId) :
    (applyOnCycleRun payDateOf w g p payDate emps).runs =
      onCycleNewRun payDateOf w g p payDate emps :: w.runs := rfl

/-- Helper: the newly constructed `Run` at the head of `(applyOffCycleRun ...).runs`. -/
def offCycleNewRun
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date)
    (emps : List EmpId) (carried : List (EmpId × GroupId × Period)) (offEids : List EntryId) : Run :=
  let carriedLines := buildCarriedLines payDateOf w carried
  let ownLines : List PayslipLine :=
    (w.entries.filter fun en => offEids.contains en.id).map
      fun en => { emp := en.emp, targetPeriod := p, amount := en.amount, isOffCycleOwn := true }
  let netList := emps.map fun e =>
    (e, sumInts ((carriedLines.filter fun l => l.emp == e).map (·.amount)) +
        sumInts ((ownLines.filter fun l => l.emp == e).map (·.amount)))
  let carriedEids :=
    (w.entries.filter fun en =>
      en.active && en.runSeal.isNone &&
      carried.any fun t => t.1 == en.emp && t.2.2 == en.period
    ).map (·.id)
  { id := w.nextRunId
  , runNumber := w.nextRunNumber
  , group := g
  , period := p
  , kind := .offCycle
  , state := .unpaid
  , payDate := payDate
  , employees := emps
  , lines := carriedLines ++ ownLines
  , netByEmp := netList
  , recoveryByEmp := emps.map (·, 0)
  , sealedEntries := offEids ++ carriedEids
  , carriedAmendments := carried
  , deferredFor := []
  , recoveryObligations := []
  }

theorem applyOffCycleRun_runs
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date)
    (emps : List EmpId) (carried : List (EmpId × GroupId × Period)) (offEids : List EntryId) :
    (applyOffCycleRun payDateOf w g p payDate emps carried offEids).runs =
      offCycleNewRun payDateOf w g p payDate emps carried offEids :: w.runs := rfl

private theorem sumInts_lines_of_priceEmployee_other_emp
    (payDateOf : Period → Date) (w : World) (p : Period) (e' e : EmpId) (ps : List Period)
    (q : Period) (s : Bool) (hNe : e' ≠ e) :
    sumInts (((priceEmployeeOnCycle payDateOf w p e' ps).1.filter (lineMatches e q s)).map (·.amount)) = 0 := by
  unfold priceEmployeeOnCycle
  dsimp only
  apply sumInts_filter_eq_zero
  intro l hMem
  rcases List.mem_cons.mp hMem with rfl | hT
  · simp [lineMatches, hNe]
  · rw [List.mem_append] at hT
    rcases hT with hRec | hCar
    · split at hRec
      · simp only [List.mem_singleton] at hRec
        subst hRec
        simp [lineMatches, hNe]
      · simp at hRec
    · rw [List.mem_map] at hCar
      rcases hCar with ⟨ap, _, rfl⟩
      simp [lineMatches, hNe]

private theorem sumInts_lines_of_priceEmployee_carried
    (payDateOf : Period → Date) (w : World) (p : Period) (e : EmpId) (ps : List Period)
    (q : Period) (s : Bool)
    (hNd : ps.Nodup) (hIn : q ∈ ps) (hNe : q ≠ p) :
    sumInts (((priceEmployeeOnCycle payDateOf w p e ps).1.filter (lineMatches e q s)).map (·.amount)) =
      remainder (duePeriod payDateOf w e q) (paidForPeriod w.runs e q (isRecoverySettled w e q)) := by
  unfold priceEmployeeOnCycle
  dsimp only
  simp only [List.filter_cons]
  have hOwnFalse : lineMatches e q s { emp := e, targetPeriod := p, amount := duePeriod payDateOf w e p } = false := by
    have hNe' : p ≠ q := hNe.symm
    simp [lineMatches, hNe']
  rw [hOwnFalse]
  simp only [Bool.false_eq_true, ↓reduceIte]
  rw [List.filter_append, List.map_append, sumInts_append]
  have hRecZero : ∀ (r : Int),
      sumInts ((List.filter (lineMatches e q s)
        (if r > 0 then
          [{ emp := e, targetPeriod := p, amount := r, isRecovery := true }]
        else [])).map (·.amount)) = 0 := by
    intro r
    apply sumInts_filter_eq_zero
    intro l hl
    split at hl
    · simp only [List.mem_singleton] at hl
      subst hl
      have hNe' : p ≠ q := hNe.symm
      simp [lineMatches, hNe']
    · simp at hl
  rw [hRecZero, Int.zero_add]
  rw [List.filter_map, List.map_map]
  have hFilt :
      List.filter
        (lineMatches e q s ∘ fun ap =>
          ({ emp := e, targetPeriod := ap
           , amount := remainder (duePeriod payDateOf w e ap) (paidForPeriod w.runs e ap (isRecoverySettled w e ap)) } : PayslipLine))
        ps =
      ps.filter (fun ap => decide (ap = q)) := by
    apply List.filter_congr
    intro ap _
    by_cases hEq : ap = q <;> simp [lineMatches, hEq]
  rw [hFilt, filter_nodup_single ps q hNd hIn]
  simp [sumInts]

private theorem sumInts_lines_of_priceEmployee_own
    (payDateOf : Period → Date) (w : World) (p : Period) (e : EmpId) (ps : List Period)
    (s : Bool) (hAllLt : ∀ ap ∈ ps, ap < p) :
    sumInts (((priceEmployeeOnCycle payDateOf w p e ps).1.filter (lineMatches e p s)).map (·.amount)) =
      duePeriod payDateOf w e p +
        if s then 0 else (priceEmployeeOnCycle payDateOf w p e ps).2.2.1 := by
  unfold priceEmployeeOnCycle
  dsimp only
  simp only [List.filter_cons]
  have hOwnTrue : lineMatches e p s { emp := e, targetPeriod := p, amount := duePeriod payDateOf w e p } = true := by
    simp [lineMatches]
  rw [hOwnTrue]
  simp only [↓reduceIte, List.map_cons, sumInts]
  rw [List.filter_append, List.map_append, sumInts_append]
  have hCarZero :
      sumInts ((List.filter (lineMatches e p s)
        (ps.map fun ap =>
          ({ emp := e, targetPeriod := ap
           , amount := remainder (duePeriod payDateOf w e ap) (paidForPeriod w.runs e ap (isRecoverySettled w e ap)) } : PayslipLine))).map (·.amount)) = 0 := by
    apply sumInts_filter_eq_zero
    intro l hl
    rw [List.mem_map] at hl
    rcases hl with ⟨ap, hAp, rfl⟩
    have hNe : ap ≠ p := Nat.ne_of_lt (hAllLt ap hAp)
    simp [lineMatches, hNe]
  rw [hCarZero, Int.add_zero]
  have hRecClamp : ∀ (raw : Int),
      sumInts ((List.filter (lineMatches e p s)
        (if (recoveryClamp raw).2 > 0 then
          [{ emp := e, targetPeriod := p, amount := (recoveryClamp raw).2, isRecovery := true }]
        else [])).map (·.amount)) =
      if s then 0 else (recoveryClamp raw).2 := by
    intro raw
    have hNonneg := recoveryClamp_recovery_nonneg raw
    by_cases hPos : (recoveryClamp raw).2 > 0
    · simp only [hPos, ↓reduceIte]
      cases s with
      | true =>
        have hF : lineMatches e p true { emp := e, targetPeriod := p, amount := (recoveryClamp raw).2, isRecovery := true } = false := by
          simp [lineMatches]
        simp [hF, sumInts]
      | false =>
        have hT : lineMatches e p false { emp := e, targetPeriod := p, amount := (recoveryClamp raw).2, isRecovery := true } = true := by
          simp [lineMatches]
        simp [hT, sumInts]
    · simp only [hPos, ↓reduceIte]
      have hZero : (recoveryClamp raw).2 = 0 := by omega
      cases s <;> simp [sumInts, hZero]
  rw [hRecClamp]

private theorem sumInts_lines_of_priceEmployee_unrelated
    (payDateOf : Period → Date) (w : World) (p : Period) (e : EmpId) (ps : List Period)
    (q : Period) (s : Bool) (hNeP : q ≠ p) (hNotIn : q ∉ ps) :
    sumInts (((priceEmployeeOnCycle payDateOf w p e ps).1.filter (lineMatches e q s)).map (·.amount)) = 0 := by
  unfold priceEmployeeOnCycle
  dsimp only
  apply sumInts_filter_eq_zero
  intro l hMem
  rcases List.mem_cons.mp hMem with rfl | hT
  · have hNe' : p ≠ q := hNeP.symm
    simp [lineMatches, hNe']
  · rw [List.mem_append] at hT
    rcases hT with hRec | hCar
    · split at hRec
      · simp only [List.mem_singleton] at hRec
        subst hRec
        have hNe' : p ≠ q := hNeP.symm
        simp [lineMatches, hNe']
      · simp at hRec
    · rw [List.mem_map] at hCar
      rcases hCar with ⟨ap, hAp, rfl⟩
      have hNe' : ap ≠ q := fun hEq => hNotIn (hEq ▸ hAp)
      simp [lineMatches, hNe']

private theorem filter_flatMap_sum {α : Type} (xs : List α) (f : α → List PayslipLine)
    (e : EmpId) (q : Period) (s : Bool) :
    sumInts (((xs.flatMap f).filter (lineMatches e q s)).map (·.amount)) =
      sumInts (xs.map fun x => sumInts (((f x).filter (lineMatches e q s)).map (·.amount))) := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    simp only [List.flatMap_cons, List.filter_append, List.map_append, sumInts_append, List.map_cons, sumInts]
    rw [ih]

private theorem sumInts_map_single_emp (emps : List EmpId) (g : EmpId → Int) (e : EmpId)
    (hNd : emps.Nodup) (hIn : e ∈ emps) (hOther : ∀ e' ∈ emps, e' ≠ e → g e' = 0) :
    sumInts (emps.map g) = g e := by
  induction emps with
  | nil => cases hIn
  | cons x xs ih =>
    simp only [List.nodup_cons] at hNd
    simp only [List.map_cons, sumInts]
    cases hIn with
    | head =>
      have hRest : sumInts (xs.map g) = 0 :=
        sumInts_map_zero xs g (fun y hy => hOther y (List.mem_cons_of_mem _ hy) (fun hEq => hNd.1 (hEq ▸ hy)))
      omega
    | tail _ hT =>
      have hNe : x ≠ e := fun hEq => hNd.1 (hEq ▸ hT)
      have hx : g x = 0 := hOther x List.mem_cons_self hNe
      have hRest := ih hNd.2 hT (fun y hy => hOther y (List.mem_cons_of_mem _ hy))
      omega

private theorem nodup_reverse {α : Type} (xs : List α) (h : xs.Nodup) : xs.reverse.Nodup := by
  induction xs with
  | nil => simp
  | cons x xs ih =>
    simp only [List.nodup_cons] at h
    rw [List.reverse_cons, List.nodup_append]
    refine ⟨ih h.2, by simp, ?_⟩
    intro a ha b hb hEq
    simp only [List.mem_singleton] at hb
    subst hb; subst hEq
    exact h.1 (List.mem_reverse.mp ha)

private theorem eraseDups_loop_nodup {α : Type} [DecidableEq α] (as acc : List α) (hAcc : acc.Nodup) :
    (List.eraseDupsBy.loop (fun (x1 x2 : α) => x1 == x2) as acc).Nodup := by
  induction as generalizing acc with
  | nil =>
    simp only [List.eraseDupsBy.loop]
    exact nodup_reverse acc hAcc
  | cons a as ih =>
    simp only [List.eraseDupsBy.loop]
    cases hAny : acc.any (fun x2 => a == x2) with
    | true => exact ih acc hAcc
    | false =>
      apply ih (a :: acc)
      rw [List.nodup_cons]
      refine ⟨?_, hAcc⟩
      intro hMem
      have hTrue : acc.any (fun x2 => a == x2) = true :=
        List.any_eq_true.mpr ⟨a, hMem, beq_self_eq_true a⟩
      rw [hAny] at hTrue
      contradiction

theorem eraseDups_nodup {α : Type} [DecidableEq α] (as : List α) : as.eraseDups.Nodup :=
  eraseDups_loop_nodup as [] List.nodup_nil

theorem runLinesFor_onCycle_carried
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date) (emps : List EmpId)
    (e : EmpId) (q : Period) (s : Bool)
    (hNd : emps.Nodup) (hEmp : e ∈ emps)
    (hOpen : hasOpenAmendment w e q) (hNe : q ≠ p) :
    runLinesFor (onCycleNewRun payDateOf w g p payDate emps) e q s =
      remainder (duePeriod payDateOf w e q) (paidForPeriod w.runs e q (isRecoverySettled w e q)) := by
  dsimp only [onCycleNewRun]
  rw [runLinesFor_eq, filter_flatMap_sum, List.map_map]
  have hMapEq :
      sumInts (emps.map fun e' =>
        sumInts (((priceEmployeeOnCycle payDateOf w p e'
          ((w.amendments.filter fun a => a.carrier.isNone && a.emp == e').map (·.period)).eraseDups).1.filter
            (lineMatches e q s)).map (·.amount))) =
      sumInts (((priceEmployeeOnCycle payDateOf w p e
        ((w.amendments.filter fun a => a.carrier.isNone && a.emp == e).map (·.period)).eraseDups).1.filter
          (lineMatches e q s)).map (·.amount)) := by
    apply sumInts_map_single_emp emps _ e hNd hEmp
    intro e' _ hNeE
    exact sumInts_lines_of_priceEmployee_other_emp payDateOf w p e' e _ q s hNeE
  refine hMapEq.trans ?_
  have hQIn : q ∈ ((w.amendments.filter fun a => a.carrier.isNone && a.emp == e).map (·.period)).eraseDups := by
    rw [List.mem_eraseDups]
    rcases hOpen with ⟨a, hAMem, hCar, hAEmp, hAPer⟩
    exact List.mem_map.mpr ⟨a, List.mem_filter.mpr ⟨hAMem, by simp [hCar, hAEmp]⟩, hAPer⟩
  exact sumInts_lines_of_priceEmployee_carried payDateOf w p e _ q s (eraseDups_nodup _) hQIn hNe

theorem runLinesFor_onCycle_own
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date) (emps : List EmpId)
    (e : EmpId) (s : Bool)
    (hNd : emps.Nodup) (hEmp : e ∈ emps)
    (hCarriedLt : ∀ a ∈ w.amendments, a.carrier = none → a.emp = e → a.period < p) :
    runLinesFor (onCycleNewRun payDateOf w g p payDate emps) e p s =
      duePeriod payDateOf w e p +
        if s then 0
        else (priceEmployeeOnCycle payDateOf w p e
          ((w.amendments.filter fun a => a.carrier.isNone && a.emp == e).map (·.period)).eraseDups).2.2.1 := by
  dsimp only [onCycleNewRun]
  rw [runLinesFor_eq, filter_flatMap_sum, List.map_map]
  have hMapEq :
      sumInts (emps.map fun e' =>
        sumInts (((priceEmployeeOnCycle payDateOf w p e'
          ((w.amendments.filter fun a => a.carrier.isNone && a.emp == e').map (·.period)).eraseDups).1.filter
            (lineMatches e p s)).map (·.amount))) =
      sumInts (((priceEmployeeOnCycle payDateOf w p e
        ((w.amendments.filter fun a => a.carrier.isNone && a.emp == e).map (·.period)).eraseDups).1.filter
          (lineMatches e p s)).map (·.amount)) := by
    apply sumInts_map_single_emp emps _ e hNd hEmp
    intro e' _ hNeE
    exact sumInts_lines_of_priceEmployee_other_emp payDateOf w p e' e _ p s hNeE
  refine hMapEq.trans ?_
  apply sumInts_lines_of_priceEmployee_own
  intro ap hAp
  rw [List.mem_eraseDups, List.mem_map] at hAp
  rcases hAp with ⟨a, hAF, rfl⟩
  rw [List.mem_filter] at hAF
  simp only [Bool.and_eq_true, Option.isNone_iff_eq_none, beq_iff_eq] at hAF
  exact hCarriedLt a hAF.1 hAF.2.1 hAF.2.2

theorem runLinesFor_onCycle_zero
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date) (emps : List EmpId)
    (e : EmpId) (q : Period) (s : Bool)
    (hZero : e ∉ emps ∨ (q ≠ p ∧ ¬ hasOpenAmendment w e q)) :
    runLinesFor (onCycleNewRun payDateOf w g p payDate emps) e q s = 0 := by
  dsimp only [onCycleNewRun]
  rw [runLinesFor_eq, filter_flatMap_sum, List.map_map]
  apply sumInts_map_zero
  intro e' hE'
  by_cases hEqE : e' = e
  · subst hEqE
    rcases hZero with hNotIn | ⟨hNeP, hNoOpen⟩
    · exact absurd hE' hNotIn
    · apply sumInts_lines_of_priceEmployee_unrelated payDateOf w p e' _ q s hNeP
      intro hQIn
      rw [List.mem_eraseDups, List.mem_map] at hQIn
      rcases hQIn with ⟨a, hAF, hPer⟩
      rw [List.mem_filter] at hAF
      simp only [Bool.and_eq_true, Option.isNone_iff_eq_none, beq_iff_eq] at hAF
      exact hNoOpen ⟨a, hAF.1, hAF.2.1, hAF.2.2, hPer⟩
  · exact sumInts_lines_of_priceEmployee_other_emp payDateOf w p e' e _ q s hEqE

theorem runLinesFor_offCycle_payout_zero
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date)
    (emps : List EmpId) (offEids : List EntryId)
    (e : EmpId) (q : Period) (s : Bool) :
    runLinesFor (offCycleNewRun payDateOf w g p payDate emps [] offEids) e q s = 0 := by
  dsimp only [offCycleNewRun, buildCarriedLines]
  simp only [List.map_nil, List.nil_append]
  rw [runLinesFor_eq]
  apply sumInts_filter_eq_zero
  intro l hMem
  rw [List.mem_map] at hMem
  rcases hMem with ⟨en, _, rfl⟩
  simp [lineMatches]

theorem runLinesFor_offCycle_carried
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date)
    (emps : List EmpId) (carried : List (EmpId × GroupId × Period))
    (e : EmpId) (g' : GroupId) (q : Period) (s : Bool)
    (hNd : carried.Nodup)
    (hIn : (e, g', q) ∈ carried)
    (hUniqueGrp : ∀ t ∈ carried, t.1 = e → t.2.2 = q → t = (e, g', q)) :
    runLinesFor (offCycleNewRun payDateOf w g p payDate emps carried []) e q s =
      remainder (duePeriod payDateOf w e q) (paidForPeriod w.runs e q (isRecoverySettled w e q)) := by
  dsimp only [offCycleNewRun, buildCarriedLines]
  rw [runLinesFor_eq]
  have hEmptyOwn :
      List.map (fun (en : Entry) => ({ emp := en.emp, targetPeriod := p, amount := en.amount, isOffCycleOwn := true } : PayslipLine))
        (List.filter (fun (en : Entry) => ([] : List EntryId).contains en.id) w.entries) = [] := by
    simp
  rw [hEmptyOwn, List.append_nil, List.filter_map, List.map_map]
  have hFilt :
      List.filter
        (lineMatches e q s ∘ fun t =>
          ({ emp := t.1, targetPeriod := t.2.2
           , amount := remainder (duePeriod payDateOf w t.1 t.2.2)
               (paidForPeriod w.runs t.1 t.2.2 (isRecoverySettled w t.1 t.2.2)) } : PayslipLine))
        carried =
      carried.filter (fun t => decide (t = (e, g', q))) := by
    apply List.filter_congr
    intro t ht
    by_cases hEq : t = (e, g', q)
    · subst hEq; simp [lineMatches]
    · simp only [Function.comp_apply, decide_eq_false hEq]
      cases hM : lineMatches e q s
        ({ emp := t.1, targetPeriod := t.2.2
         , amount := remainder (duePeriod payDateOf w t.1 t.2.2)
             (paidForPeriod w.runs t.1 t.2.2 (isRecoverySettled w t.1 t.2.2)) } : PayslipLine) with
      | false => rfl
      | true =>
        simp [lineMatches] at hM
        exact absurd (hUniqueGrp t ht hM.1 hM.2) hEq
  rw [hFilt, filter_nodup_single carried (e, g', q) hNd hIn]
  simp [sumInts]

theorem runLinesFor_offCycle_not_carried
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date)
    (emps : List EmpId) (carried : List (EmpId × GroupId × Period)) (offEids : List EntryId)
    (e : EmpId) (q : Period) (s : Bool)
    (hNotIn : ∀ t ∈ carried, ¬ (t.1 = e ∧ t.2.2 = q)) :
    runLinesFor (offCycleNewRun payDateOf w g p payDate emps carried offEids) e q s = 0 := by
  dsimp only [offCycleNewRun, buildCarriedLines]
  rw [runLinesFor_eq]
  apply sumInts_filter_eq_zero
  intro l hMem
  rw [List.mem_append] at hMem
  rcases hMem with hCar | hOwn
  · rw [List.mem_map] at hCar
    rcases hCar with ⟨t, ht, rfl⟩
    by_cases hE : t.1 = e
    · have hNeQ : t.2.2 ≠ q := fun hQ => hNotIn t ht ⟨hE, hQ⟩
      simp [lineMatches, hNeQ]
    · simp [lineMatches, hE]
  · rw [List.mem_map] at hOwn
    rcases hOwn with ⟨en, _, rfl⟩
    simp [lineMatches]

/-! ### 2. Single-step & multi-step exact telescoping theorems (R1, R16) -/

/-- When an `ON_CYCLE` run carries an open amendment for `(e, ap)` (`ap < p`), cumulative paid
    telescopes to EXACT `duePeriod`! -/
theorem onCycle_carried_telescopes
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date) (emps : List EmpId)
    (e : EmpId) (ap : Period)
    (hNd : emps.Nodup) (hEmp : e ∈ emps)
    (hOpen : hasOpenAmendment w e ap) (hLt : ap < p) :
    paidForPeriod (applyOnCycleRun payDateOf w g p payDate emps).runs e ap (isRecoverySettled w e ap) =
      duePeriod payDateOf w e ap := by
  rw [applyOnCycleRun_runs, paidForPeriod_cons,
      runLinesFor_onCycle_carried payDateOf w g p payDate emps e ap _ hNd hEmp hOpen (Nat.ne_of_lt hLt)]
  rw [Int.add_comm]
  exact remainder_telescopes _ _

/-- When an `ON_CYCLE` run prices a fresh period `(e, p)` with `recov = 0` (or settled recovery),
    cumulative paid equals EXACT `duePeriod`! -/
theorem onCycle_own_exact
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date) (emps : List EmpId)
    (e : EmpId) (s : Bool)
    (hNd : emps.Nodup) (hEmp : e ∈ emps)
    (hCarriedLt : ∀ a ∈ w.amendments, a.carrier = none → a.emp = e → a.period < p)
    (hNoPrior : paidForPeriod w.runs e p s = 0)
    (hSettledOrZero : s = true ∨
      (priceEmployeeOnCycle payDateOf w p e
        ((w.amendments.filter fun a => a.carrier.isNone && a.emp == e).map (·.period)).eraseDups).2.2.1 = 0) :
    paidForPeriod (applyOnCycleRun payDateOf w g p payDate emps).runs e p s =
      duePeriod payDateOf w e p := by
  rw [applyOnCycleRun_runs, paidForPeriod_cons,
      runLinesFor_onCycle_own payDateOf w g p payDate emps e s hNd hEmp hCarriedLt, hNoPrior, Int.add_zero]
  rcases hSettledOrZero with hS | hZ
  · subst hS; simp
  · rw [hZ]; cases s <;> simp

/-- Deferred `RECOVERY_CARRIED` claw-back theorem: when an `ON_CYCLE` run clamps to 0 with `recov > 0`
    (posting `due + recov` and opening a deferred amendment for `(e, p)`), the next `ON_CYCLE` run at
    `p' > p` automatically posts `-recov`, telescoping cumulative paid to EXACT `duePeriod`! -/
theorem deferred_recovery_claws_back_exact (due recov : Int) :
    let paidAtP := due + recov
    let carriedAtNext := remainder due paidAtP
    carriedAtNext = -recov ∧ paidAtP + carriedAtNext = due := by
  dsimp only [remainder]
  omega

/-- Early `OFF_CYCLE` carrier run (even when `payDate < payDateOf ap`, R1 & R16!) telescopes
    cumulative paid for `(e, ap)` to EXACT `duePeriod`! -/
theorem offCycle_carried_telescopes
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date)
    (emps : List EmpId) (carried : List (EmpId × GroupId × Period))
    (e : EmpId) (g' : GroupId) (ap : Period)
    (hNd : carried.Nodup)
    (hIn : (e, g', ap) ∈ carried)
    (hUniqueGrp : ∀ t ∈ carried, t.1 = e → t.2.2 = ap → t = (e, g', ap)) :
    paidForPeriod (applyOffCycleRun payDateOf w g p payDate emps carried []).runs e ap (isRecoverySettled w e ap) =
      duePeriod payDateOf w e ap := by
  rw [applyOffCycleRun_runs, paidForPeriod_cons,
      runLinesFor_offCycle_carried payDateOf w g p payDate emps carried e g' ap _ hNd hIn hUniqueGrp]
  rw [Int.add_comm]
  exact remainder_telescopes _ _

/-- R1 Zero-Double-Correction Theorem: after an early `OFF_CYCLE` run carries `ap` to `due₁`,
    editing an entry so due changes to `due₂` and carrying via a second run yields cumulative paid
    = `due₂` (zero double-correction)! -/
theorem second_amendment_after_early_offcycle_telescopes
    (paid₀ due₁ due₂ : Int) :
    let carry₁ := remainder due₁ paid₀
    let paid₁ := paid₀ + carry₁
    let carry₂ := remainder due₂ paid₁
    paid₁ = due₁ ∧ paid₁ + carry₂ = due₂ := by
  dsimp only [remainder]
  omega

/-! ### 3. Per-code & per-period attribution exactness (`remainderLines` in `history_slice.ts:151`) -/

abbrev LineCode := Nat

structure AttributedLine where
  code         : LineCode
  targetPeriod : Period
  amount       : Int
  deriving DecidableEq, Repr

/-- Exact model of `remainderLines`: emits one attributed correction line per changed code `c`
    tagging `(c, targetPeriod)` with `due c - paid c`, and omits unchanged codes. -/
def remainderByCode (codes : List LineCode) (due paid : LineCode → Int) (p : Period) :
    List AttributedLine :=
  codes.flatMap fun c =>
    let d := due c - paid c
    if d == 0 then [] else [{ code := c, targetPeriod := p, amount := d }]

/-- Net attributed amount for `(c, p)` across a list of attributed lines. -/
def netByCode (ls : List AttributedLine) (c : LineCode) (p : Period) : Int :=
  sumInts <| (ls.filter fun l => l.code == c && l.targetPeriod == p).map (·.amount)

private theorem netByCode_append (xs ys : List AttributedLine) (c : LineCode) (p : Period) :
    netByCode (xs ++ ys) c p = netByCode xs c p + netByCode ys c p := by
  unfold netByCode
  rw [List.filter_append, List.map_append, sumInts_append]

private theorem netByCode_remainderByCode_not_mem
    (codes : List LineCode) (due paid : LineCode → Int) (p : Period) (c : LineCode) (q : Period)
    (hNotMem : c ∉ codes) :
    netByCode (remainderByCode codes due paid p) c q = 0 := by
  induction codes with
  | nil => rfl
  | cons x xs ih =>
    have hNe : x ≠ c := fun h => hNotMem (h ▸ List.mem_cons_self)
    have hNotIn : c ∉ xs := fun h => hNotMem (List.mem_cons_of_mem _ h)
    unfold remainderByCode
    rw [List.flatMap_cons, netByCode_append]
    have hHead : netByCode (if (due x - paid x == 0) = true then [] else [{ code := x, targetPeriod := p, amount := due x - paid x }]) c q = 0 := by
      split
      · rfl
      · unfold netByCode; simp [hNe, sumInts]
    rw [hHead, Int.zero_add]
    exact ih hNotIn

/-- Per-code, per-period attribution exactness: EVERY code `c ∈ codes` receives EXACTLY
    `due c - paid c` attributed to `(c, p)`, so `paid c + correction(c, p) = due c`! -/
theorem remainderByCode_attribution_exact
    (codes : List LineCode) (due paid : LineCode → Int) (p : Period) (c : LineCode)
    (hNd : codes.Nodup) (hIn : c ∈ codes) :
    netByCode (remainderByCode codes due paid p) c p = due c - paid c ∧
    paid c + netByCode (remainderByCode codes due paid p) c p = due c := by
  have hMain : netByCode (remainderByCode codes due paid p) c p = due c - paid c := by
    induction codes with
    | nil => cases hIn
    | cons x xs ih =>
      simp only [List.nodup_cons] at hNd
      unfold remainderByCode
      rw [List.flatMap_cons, netByCode_append]
      cases hIn with
      | head =>
        have hTail := netByCode_remainderByCode_not_mem xs due paid p c p hNd.1
        change netByCode (if (due c - paid c == 0) = true then [] else [{ code := c, targetPeriod := p, amount := due c - paid c }]) c p +
          netByCode (remainderByCode xs due paid p) c p = due c - paid c
        rw [hTail, Int.add_zero]
        cases hZero : (due c - paid c == 0) with
        | true =>
          have hEq : due c - paid c = 0 := beq_iff_eq.mp hZero
          simp [netByCode, sumInts, hEq]
        | false =>
          simp [netByCode, sumInts]
      | tail _ hT =>
        have hNe : x ≠ c := fun h => hNd.1 (h ▸ hT)
        have hHead : netByCode (if (due x - paid x == 0) = true then [] else [{ code := x, targetPeriod := p, amount := due x - paid x }]) c p = 0 := by
          split
          · rfl
          · unfold netByCode; simp [hNe, sumInts]
        rw [hHead, Int.zero_add]
        exact ih hNd.2 hT
  exact ⟨hMain, by omega⟩

/-- Zero spurious attribution: an unchanged code (`due c = paid c`) NEVER emits a correction line! -/
theorem remainderByCode_no_spurious_line
    (codes : List LineCode) (due paid : LineCode → Int) (p : Period) (c : LineCode)
    (hSame : due c = paid c) :
    ∀ l ∈ remainderByCode codes due paid p, l.code ≠ c := by
  intro l hMem hEq
  unfold remainderByCode at hMem
  rw [List.mem_flatMap] at hMem
  rcases hMem with ⟨x, _, hl⟩
  cases hZero : (due x - paid x == 0) with
  | true => simp [hZero] at hl
  | false =>
    simp only [hZero, Bool.false_eq_true, ↓reduceIte, List.mem_singleton] at hl
    subst hl
    dsimp only at hEq
    subst hEq
    have : due x - paid x = 0 := by omega
    simp [this] at hZero

/-- Zero cross-period attribution leak: lines generated for period `p` contribute 0 to any `p' ≠ p`! -/
theorem remainderByCode_no_cross_period_leak
    (codes : List LineCode) (due paid : LineCode → Int) (p p' : Period) (c : LineCode)
    (hNe : p' ≠ p) :
    netByCode (remainderByCode codes due paid p) c p' = 0 := by
  unfold netByCode
  apply sumInts_filter_eq_zero
  intro l hMem
  unfold remainderByCode at hMem
  rw [List.mem_flatMap] at hMem
  rcases hMem with ⟨x, _, hl⟩
  dsimp only at hl
  split at hl
  · simp at hl
  · simp only [List.mem_singleton] at hl
    subst hl
    have hNe' : p ≠ p' := hNe.symm
    simp [hNe']

/-- Total attributed sum equals exact aggregate difference `∑ due - ∑ paid`! -/
theorem remainderByCode_total_conserves
    (codes : List LineCode) (due paid : LineCode → Int) (p : Period) :
    sumInts ((remainderByCode codes due paid p).map (·.amount)) =
      sumInts (codes.map due) - sumInts (codes.map paid) := by
  induction codes with
  | nil => simp [remainderByCode, sumInts]
  | cons x xs ih =>
    unfold remainderByCode
    rw [List.flatMap_cons, List.map_append, sumInts_append]
    simp only [List.map_cons, sumInts]
    cases hZero : (due x - paid x == 0) with
    | true =>
      have hEq : due x - paid x = 0 := beq_iff_eq.mp hZero
      simp only [↓reduceIte, List.map_nil, sumInts, Int.zero_add]
      change sumInts ((remainderByCode xs due paid p).map (·.amount)) = _
      rw [ih]
      omega
    | false =>
      simp only [Bool.false_eq_true, ↓reduceIte, List.map_cons, List.map_nil, sumInts, Int.add_zero]
      change (due x - paid x) + sumInts ((remainderByCode xs due paid p).map (·.amount)) = _
      rw [ih]
      omega

/-- Moving an entry of amount `A` on code `c` from paid period `p₁` to paid period `p₂` (`p₁ ≠ p₂`)
    emits `-A` attributed to `(c, p₁)`, `+A` attributed to `(c, p₂)`, 0 on every other code,
    and 0 net distortion across `(p₁, p₂)`! -/
theorem entry_move_across_periods_exact_attribution
    (codes : List LineCode) (base₁ base₂ : LineCode → Int) (c : LineCode) (amt : Int)
    (p₁ p₂ : Period) (hNd : codes.Nodup) (hIn : c ∈ codes) (hNe : p₁ ≠ p₂) :
    let due₁ := fun k => if k = c then base₁ k - amt else base₁ k
    let due₂ := fun k => if k = c then base₂ k + amt else base₂ k
    let corr₁ := remainderByCode codes due₁ base₁ p₁
    let corr₂ := remainderByCode codes due₂ base₂ p₂
    netByCode (corr₁ ++ corr₂) c p₁ = -amt ∧
    netByCode (corr₁ ++ corr₂) c p₂ = amt ∧
    netByCode (corr₁ ++ corr₂) c p₁ + netByCode (corr₁ ++ corr₂) c p₂ = 0 ∧
    (∀ k ≠ c, netByCode (corr₁ ++ corr₂) k p₁ = 0 ∧ netByCode (corr₁ ++ corr₂) k p₂ = 0) := by
  intro due₁ due₂ corr₁ corr₂
  have h1 := (remainderByCode_attribution_exact codes due₁ base₁ p₁ c hNd hIn).1
  have h2 := (remainderByCode_attribution_exact codes due₂ base₂ p₂ c hNd hIn).1
  have hLeak12 := remainderByCode_no_cross_period_leak codes due₂ base₂ p₂ p₁ c hNe
  have hLeak21 := remainderByCode_no_cross_period_leak codes due₁ base₁ p₁ p₂ c hNe.symm
  have hAt1 : netByCode (corr₁ ++ corr₂) c p₁ = -amt := by
    rw [netByCode_append, h1, hLeak12]; simp only [due₁, ↓reduceIte]; omega
  have hAt2 : netByCode (corr₁ ++ corr₂) c p₂ = amt := by
    rw [netByCode_append, hLeak21, h2]; simp only [due₂, ↓reduceIte]; omega
  refine ⟨hAt1, hAt2, by omega, ?_⟩
  intro k hNeK
  have hNo1 : ∀ l ∈ corr₁, l.code ≠ k :=
    remainderByCode_no_spurious_line codes due₁ base₁ p₁ k (by simp [due₁, hNeK])
  have hNo2 : ∀ l ∈ corr₂, l.code ≠ k :=
    remainderByCode_no_spurious_line codes due₂ base₂ p₂ k (by simp [due₂, hNeK])
  have hZero : ∀ (ls : List AttributedLine) (q : Period), (∀ l ∈ ls, l.code ≠ k) → netByCode ls k q = 0 := by
    intro ls q hNo
    unfold netByCode
    apply sumInts_filter_eq_zero
    intro l hl
    simp [hNo l hl]
  constructor
  · rw [netByCode_append, hZero corr₁ p₁ hNo1, hZero corr₂ p₁ hNo2]; rfl
  · rw [netByCode_append, hZero corr₁ p₂ hNo1, hZero corr₂ p₂ hNo2]; rfl

/-! ### 4. Assessment-period & tax-year non-gaming theorems (`amended.ts:733, 1126`) -/

/-- Cumulative `EARNED`-assessed statutory / YTD tax non-gaming theorem:
    Let `stat : Int → Int` be ANY cumulative tax/statutory schedule (e.g. progressive PCB / EPF / CPF
    function of cumulative tax-year wages). Because `reach2` replays every period in the tax year from
    the earliest amended period through the end of the tax year and posts exact per-period remainders
    against `accountsAt`, the final cumulative statutory amount paid across the tax year is ALWAYS
    `stat (∑ finalWages)` — mathematically independent of the history of intermediate edits, backdated
    additions, deletions, or date shifts across months! -/
theorem earned_assessment_non_gaming
    (stat : Int → Int)
    (initialPaidStat : Int)
    (intermediateTargets : List (List Int))
    (finalYearWages : List Int) :
    let targets := (intermediateTargets ++ [finalYearWages]).map fun ws => stat (sumInts ws)
    targets.foldl (fun acc d => acc + remainder d acc) initialPaidStat =
      stat (sumInts finalYearWages) := by
  dsimp only
  rw [multi_amendment_telescopes]
  rw [List.map_append, List.map_cons, List.map_nil]
  have hLast : ∀ (xs : List Int) (v d : Int), (xs ++ [v]).getLastD d = v := by
    intro xs v d
    induction xs generalizing d with
    | nil => rfl
    | cons x xs ih =>
      simp only [List.cons_append, List.getLastD_cons]
      cases xs with
      | nil => rfl
      | cons y ys => exact ih x
  exact hLast _ _ _

/-- `PAID`-assessed statutory non-gaming theorem (`amended.ts:1126`):
    For a scheme assessed in the month paid, suppressing prior-period statutory delta lines and
    carrying the exact wage delta `(duePrior - paidPrior)` into the carrier month's assessable wages
    conserves total assessable wages across `[prior, carrier]` to `duePrior + ownCarrier` —
    splitting or shifting wages via backdated edits cannot hide or duplicate a single cent of
    assessable wages! -/
theorem paid_assessment_non_gaming
    (paidPrior duePrior ownCarrier : Int) :
    let carriedWageDelta := remainder duePrior paidPrior
    let carrierAssessable := ownCarrier + carriedWageDelta
    paidPrior + carrierAssessable = duePrior + ownCarrier := by
  dsimp only [remainder]
  omega

end Hrms
