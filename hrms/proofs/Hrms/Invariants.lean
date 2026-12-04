/-
  Hrms/Invariants.lean
  Machine-checked safety, sealing, chronological-order, net-nonnegativity,
  recovery accounting, draft-delete invertibility, and approval soundness
  theorems over ALL reachable states of the Norbital HRMS state machine.

  Zero `sorry`s. Depends only on Lean 4 core axioms.
-/
import Hrms.Transitions

namespace Hrms

/-! ### 0. Generic list & clamp helpers (core Lean 4, zero external dependencies) -/

theorem nodup_map_inj {α β : Type} {f : α → β} {xs : List α}
    (hNd : (xs.map f).Nodup) {x y : α} (hx : x ∈ xs) (hy : y ∈ xs) (hEq : f x = f y) :
    x = y := by
  induction xs with
  | nil => cases hx
  | cons a as ih =>
    simp only [List.map_cons, List.nodup_cons] at hNd
    cases hx with
    | head =>
      cases hy with
      | head => rfl
      | tail _ hyT =>
        exfalso
        exact hNd.1 (List.mem_map.mpr ⟨y, hyT, hEq.symm⟩)
    | tail _ hxT =>
      cases hy with
      | head =>
        exfalso
        exact hNd.1 (List.mem_map.mpr ⟨x, hxT, hEq⟩)
      | tail _ hyT => exact ih hNd.2 hxT hyT

private theorem recoveryClamp_fst_of_snd_pos (raw : Int) (h : (recoveryClamp raw).2 > 0) :
    (recoveryClamp raw).1 = 0 := by
  by_cases hNeg : raw < 0
  · simp [recoveryClamp, hNeg]
  · simp [recoveryClamp, hNeg] at h

private theorem nodup_filter_map {α β : Type} (p : α → Bool) (f : α → β) (xs : List α)
    (h : (xs.map f).Nodup) : ((xs.filter p).map f).Nodup := by
  induction xs with
  | nil => simp
  | cons x xs ih =>
    simp only [List.map_cons, List.nodup_cons] at h
    simp only [List.filter_cons]
    split
    · simp only [List.map_cons, List.nodup_cons]
      refine ⟨?_, ih h.2⟩
      intro hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨y, hY, hEq⟩
      rw [List.mem_filter] at hY
      exact h.1 (List.mem_map.mpr ⟨y, hY.1, hEq⟩)
    · exact ih h.2

private theorem map_id_nodup_of_mapEntry {entries : List Entry} {eid : EntryId} {f : Entry → Entry}
    (hFid : ∀ x, (f x).id = x.id) (h : (entries.map (·.id)).Nodup) :
    ((mapEntry entries eid f).map (·.id)).Nodup := by
  have hEq : (mapEntry entries eid f).map (·.id) = entries.map (·.id) := by
    unfold mapEntry
    rw [List.map_map]
    apply List.map_congr_left
    intro x _
    dsimp only [Function.comp_apply]
    split
    · exact hFid x
    · rfl
  rw [hEq]
  exact h

private theorem map_id_nodup_of_sealEntries {entries : List Entry} {eids : List EntryId} {rid : RunId}
    (h : (entries.map (·.id)).Nodup) :
    ((sealEntries entries eids rid).map (·.id)).Nodup := by
  have hEq : (sealEntries entries eids rid).map (·.id) = entries.map (·.id) := by
    unfold sealEntries
    rw [List.map_map]
    apply List.map_congr_left
    intro x _
    dsimp only [Function.comp_apply]
    split <;> rfl
  rw [hEq]
  exact h

private theorem map_id_nodup_of_unsealByRun {entries : List Entry} {rid : RunId}
    (h : (entries.map (·.id)).Nodup) :
    ((unsealByRun entries rid).map (·.id)).Nodup := by
  have hEq : (unsealByRun entries rid).map (·.id) = entries.map (·.id) := by
    unfold unsealByRun
    rw [List.map_map]
    apply List.map_congr_left
    intro x _
    dsimp only [Function.comp_apply]
    split <;> rfl
  rw [hEq]
  exact h

private theorem runIds_nodup_of_pay {runs : List Run} {rid : RunId}
    (h : (runs.map (·.id)).Nodup) :
    ((runs.map fun x => if x.id == rid then { x with state := .paid } else x).map (·.id)).Nodup := by
  have hEq : (runs.map fun x => if x.id == rid then { x with state := .paid } else x).map (·.id) =
      runs.map (·.id) := by
    rw [List.map_map]
    apply List.map_congr_left
    intro x _
    dsimp only [Function.comp_apply]
    split <;> rfl
  rw [hEq]
  exact h

private theorem runNums_nodup_of_pay {runs : List Run} {rid : RunId}
    (h : (runs.map (·.runNumber)).Nodup) :
    ((runs.map fun x => if x.id == rid then { x with state := .paid } else x).map (·.runNumber)).Nodup := by
  have hEq : (runs.map fun x => if x.id == rid then { x with state := .paid } else x).map (·.runNumber) =
      runs.map (·.runNumber) := by
    rw [List.map_map]
    apply List.map_congr_left
    intro x _
    dsimp only [Function.comp_apply]
    split <;> rfl
  rw [hEq]
  exact h

/-! ### 1. Direct seal tampering is mathematically impossible (`guardSeal`, R3) -/

theorem tamperSeal_impossible
    (payDateOf : Period → Date) (w w' : World)
    (eid : EntryId) (mix : Bool) (target : Option RunId) :
    ¬ Step payDateOf w (.tamperSeal eid mix target) w' := by
  intro hStep
  cases hStep with
  | tamperSeal hDirect hGuard =>
    rcases hDirect with hNone | ⟨rid, hSome, hCont⟩ | hMix
    · subst hNone
      rw [guardSeal_rejects_clear] at hGuard
      contradiction
    · subst hSome
      rw [guardSeal_rejects_existing_run _ rid hCont] at hGuard
      contradiction
    · subst hMix
      rw [guardSeal_rejects_mixed_edit] at hGuard
      contradiction

/-! ### 2. Paid `OFF_CYCLE` sealed entries are permanently immutable (R2) -/

theorem paidOffCycle_cannot_edit
    (payDateOf : Period → Date) (w w' : World) (en : Entry) (newAmount : Int)
    (hUnique : ∀ x ∈ w.entries, x.id = en.id → x = en)
    (hLocked : isLockedByPaidOffCycle w en.runSeal) :
    ¬ Step payDateOf w (.editEntry en.id newAmount) w' := by
  intro hStep
  cases hStep with
  | editEntry hMem' hId _ _ hNotLocked _ =>
    have hEq := hUnique _ hMem' hId
    subst hEq
    exact hNotLocked hLocked

theorem paidOffCycle_cannot_move
    (payDateOf : Period → Date) (w w' : World) (en : Entry) (newP : Period) (newD : Date)
    (hUnique : ∀ x ∈ w.entries, x.id = en.id → x = en)
    (hLocked : isLockedByPaidOffCycle w en.runSeal) :
    ¬ Step payDateOf w (.moveEntryDate en.id newP newD) w' := by
  intro hStep
  cases hStep with
  | moveEntryDate hMem' hId _ _ _ hNotLocked _ =>
    have hEq := hUnique _ hMem' hId
    subst hEq
    exact hNotLocked hLocked

theorem paidOffCycle_cannot_delete
    (payDateOf : Period → Date) (w w' : World) (en : Entry)
    (hUnique : ∀ x ∈ w.entries, x.id = en.id → x = en)
    (hLocked : isLockedByPaidOffCycle w en.runSeal) :
    ¬ Step payDateOf w (.deleteEntry en.id) w' := by
  intro hStep
  cases hStep with
  | deleteEntry hMem' hId _ _ hNotLocked _ =>
    have hEq := hUnique _ hMem' hId
    subst hEq
    exact hNotLocked hLocked

theorem paidOffCycle_cannot_submit_approval
    (payDateOf : Period → Date) (w w' : World) (en : Entry) (newP : Period) (newD : Date) (newA : Int)
    (hUnique : ∀ x ∈ w.entries, x.id = en.id → x = en)
    (hLocked : isLockedByPaidOffCycle w en.runSeal) :
    ¬ Step payDateOf w (.submitApprovalMove en.id newP newD newA) w' := by
  intro hStep
  cases hStep with
  | submitApprovalMove hMem' hId _ _ _ hNotLocked _ =>
    have hEq := hUnique _ hMem' hId
    subst hEq
    exact hNotLocked hLocked

/-! ### 3. `RECOVERY_CARRIED` mutual exclusivity & exact accounting -/

theorem priceEmployeeOnCycle_net_nonneg
    (payDateOf : Period → Date) (w : World) (p : Period) (e : EmpId) (ps : List Period) :
    (priceEmployeeOnCycle payDateOf w p e ps).2.1 ≥ 0 := by
  unfold priceEmployeeOnCycle
  exact recoveryClamp_net_nonneg _

theorem priceEmployeeOnCycle_recovery_accounted
    (payDateOf : Period → Date) (w : World) (p : Period) (e : EmpId) (ps : List Period)
    (hPos : (priceEmployeeOnCycle payDateOf w p e ps).2.2.1 > 0) :
    (priceEmployeeOnCycle payDateOf w p e ps).2.1 = 0 ∧
    (((priceEmployeeOnCycle payDateOf w p e ps).2.2.2.1 = true ∧
      (priceEmployeeOnCycle payDateOf w p e ps).2.2.2.2 = false) ∨
     ((priceEmployeeOnCycle payDateOf w p e ps).2.2.2.1 = false ∧
      (priceEmployeeOnCycle payDateOf w p e ps).2.2.2.2 = true)) := by
  unfold priceEmployeeOnCycle at hPos ⊢
  dsimp only at hPos ⊢
  refine ⟨recoveryClamp_fst_of_snd_pos _ hPos, ?_⟩
  have hDec : decide ((recoveryClamp _).2 > 0) = true := decide_eq_true hPos
  cases hL : w.leavers.contains (e, p) with
  | false => left; simp only [hDec, Bool.not_false, Bool.and_true, Bool.and_false, and_self]
  | true => right; simp only [hDec, Bool.not_true, Bool.and_true, Bool.and_false, and_self]

/-! ### 4. `ensureAmendment` coverage & non-duplication lemmas -/

theorem ensureAmendment_covers
    (w : World) (e : EmpId) (p : Period)
    (hPaid : hasPaidOnCycle w e p) :
    hasOpenAmendment { w with amendments := ensureAmendment w e p } e p := by
  unfold ensureAmendment paidOnCycleGroup
  rcases hPaid with ⟨r, hMem, hKind, hState, hEmp, hPer⟩
  have hPred : (r.kind == .onCycle && r.state == .paid && r.employees.contains e && r.period == p) = true := by
    simp [hKind, hState, hPer, hEmp]
  cases hFind : w.runs.find? (fun r => r.kind == .onCycle && r.state == .paid && r.employees.contains e && r.period == p) with
  | none =>
    have hFalse := List.find?_eq_none.mp hFind r hMem
    rw [hPred] at hFalse
    contradiction
  | some rFound =>
    dsimp only [Option.map_some]
    cases hOpen : hasOpenAmendmentBool w e p with
    | true =>
      unfold hasOpenAmendmentBool at hOpen
      simp only [List.any_eq_true, Bool.and_eq_true, Option.isNone_iff_eq_none, beq_iff_eq] at hOpen
      rcases hOpen with ⟨a, hAMem, ⟨hCar, hAEmp⟩, hAPer⟩
      exact ⟨a, hAMem, hCar, hAEmp, hAPer⟩
    | false =>
      simp only [Bool.false_eq_true, ↓reduceIte]
      exact ⟨{ emp := e, group := rFound.group, period := p, carrier := none },
             List.mem_cons_self, rfl, rfl, rfl⟩

theorem ensureAmendment_preserves_open
    (w : World) (e e' : EmpId) (p p' : Period)
    (hOpen : hasOpenAmendment w e' p') :
    hasOpenAmendment { w with amendments := ensureAmendment w e p } e' p' := by
  rcases hOpen with ⟨a, hMem, hCar, hEmp, hPer⟩
  unfold hasOpenAmendment ensureAmendment
  dsimp only
  cases paidOnCycleGroup w e p with
  | none => exact ⟨a, hMem, hCar, hEmp, hPer⟩
  | some g =>
    dsimp only
    split
    · exact ⟨a, hMem, hCar, hEmp, hPer⟩
    · exact ⟨a, List.mem_cons_of_mem _ hMem, hCar, hEmp, hPer⟩

theorem ensureAmendments_preserves_open
    (w : World) (e e' : EmpId) (ps : List Period) (p' : Period)
    (hOpen : hasOpenAmendment w e' p') :
    hasOpenAmendment { w with amendments := ensureAmendments w e ps } e' p' := by
  unfold ensureAmendments
  induction ps generalizing w with
  | nil => exact hOpen
  | cons p ps ih =>
    simp only [List.foldl_cons]
    have h1 := ensureAmendment_preserves_open w e e' p p' hOpen
    exact ih { w with amendments := ensureAmendment w e p } h1

theorem ensureAmendments_covers
    (w : World) (e : EmpId) (ps : List Period) (p : Period)
    (hIn : p ∈ ps) (hPaid : hasPaidOnCycle w e p) :
    hasOpenAmendment { w with amendments := ensureAmendments w e ps } e p := by
  unfold ensureAmendments
  induction ps generalizing w with
  | nil => simp at hIn
  | cons q qs ih =>
    simp only [List.foldl_cons]
    cases hIn with
    | head =>
      have h1 := ensureAmendment_covers w e p hPaid
      exact ensureAmendments_preserves_open { w with amendments := ensureAmendment w e p } e e qs p h1
    | tail _ hTail =>
      have hPaid' : hasPaidOnCycle { w with amendments := ensureAmendment w e q } e p := hPaid
      exact ih { w with amendments := ensureAmendment w e q } hTail hPaid'

/-! ### 5. Master structural safety invariant over ALL `Reachable` worlds -/

structure SafeWorld (w : World) : Prop where
  runIds_lt      : ∀ r ∈ w.runs, r.id < w.nextRunId
  runNums_lt     : ∀ r ∈ w.runs, r.runNumber < w.nextRunNumber
  runIds_nodup   : (w.runs.map (·.id)).Nodup
  runNums_nodup  : (w.runs.map (·.runNumber)).Nodup
  entryIds_nodup : (w.entries.map (·.id)).Nodup
  net_nonneg     : ∀ r ∈ w.runs, ∀ p ∈ r.netByEmp, p.2 ≥ 0
  seals_valid    : ∀ en ∈ w.entries, ∀ rid, en.runSeal = some rid →
    ∃ r ∈ w.runs, r.id = rid ∧ en.emp ∈ r.employees
  offCycle_bound : ∀ r ∈ w.runs, r.kind = .offCycle → ∀ t ∈ r.carriedAmendments, t.2.2 ≤ r.period
  onCycle_mono   : ∀ r₁ ∈ w.runs, ∀ r₂ ∈ w.runs,
    r₁.group = r₂.group → r₁.kind = .onCycle → r₂.kind = .onCycle →
    r₁.runNumber < r₂.runNumber → r₁.period < r₂.period
  /-- R15 invariant: no `ON_CYCLE` run in pay group `g` was ever created after an `UNPAID` run
      (whether `ON_CYCLE` or `OFF_CYCLE`) of `g`! -/
  no_onCycle_after_unpaid : ∀ r₁ ∈ w.runs, ∀ r₂ ∈ w.runs,
    r₁.group = r₂.group → r₁.state = .unpaid → r₂.kind = .onCycle →
    ¬ (r₁.runNumber < r₂.runNumber)

theorem safeWorld_empty : SafeWorld World.empty := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩ <;> simp [World.empty]

/-- Every single HRMS transition preserves `SafeWorld`! -/
theorem safeWorld_step
    {payDateOf : Period → Date} {w w' : World} {act : Action}
    (hSafe : SafeWorld w) (hStep : Step payDateOf w act w')
    (hApSeals : ∀ ap ∈ w.approvals, ∀ rid, ap.beforeSeal = some rid →
      ∃ r ∈ w.runs, r.id = rid ∧ ap.emp ∈ r.employees)
    (hApEmpMatch : ∀ ap ∈ w.approvals, ∀ en ∈ w.entries, en.id = ap.entryId → en.emp = ap.emp) :
    SafeWorld w' := by
  cases hStep with
  | createEntry hFresh _ hUnsealed _ _ =>
    refine
      { runIds_lt := hSafe.runIds_lt
      , runNums_lt := hSafe.runNums_lt
      , runIds_nodup := hSafe.runIds_nodup
      , runNums_nodup := hSafe.runNums_nodup
      , entryIds_nodup := ?_
      , net_nonneg := hSafe.net_nonneg
      , seals_valid := ?_
      , offCycle_bound := hSafe.offCycle_bound
      , onCycle_mono := hSafe.onCycle_mono
      , no_onCycle_after_unpaid := hSafe.no_onCycle_after_unpaid }
    · simp only [List.map_cons, List.nodup_cons]
      refine ⟨?_, hSafe.entryIds_nodup⟩
      intro hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, hEq⟩
      exact hFresh x hx hEq
    · intro en hMem rid hSeal
      cases hMem with
      | head => rw [hUnsealed] at hSeal; contradiction
      | tail _ hT => exact hSafe.seals_valid en hT rid hSeal

  | @editEntry eid _ _ _ _ _ _ _ _ =>
    refine
      { runIds_lt := hSafe.runIds_lt
      , runNums_lt := hSafe.runNums_lt
      , runIds_nodup := hSafe.runIds_nodup
      , runNums_nodup := hSafe.runNums_nodup
      , entryIds_nodup := map_id_nodup_of_mapEntry (fun _ => rfl) hSafe.entryIds_nodup
      , net_nonneg := hSafe.net_nonneg
      , seals_valid := ?_
      , offCycle_bound := hSafe.offCycle_bound
      , onCycle_mono := hSafe.onCycle_mono
      , no_onCycle_after_unpaid := hSafe.no_onCycle_after_unpaid }
    intro en hMem rid hSeal
    dsimp only at hMem ⊢
    unfold mapEntry at hMem
    rw [List.mem_map] at hMem
    rcases hMem with ⟨x, hx, hEq⟩
    subst hEq
    cases hX : (x.id == eid) with
    | true =>
      simp only [hX, ↓reduceIte] at hSeal ⊢
      exact hSafe.seals_valid x hx rid hSeal
    | false =>
      simp only [hX, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
      exact hSafe.seals_valid x hx rid hSeal

  | @moveEntryDate eid _ _ _ _ _ _ _ _ _ _ =>
    refine
      { runIds_lt := hSafe.runIds_lt
      , runNums_lt := hSafe.runNums_lt
      , runIds_nodup := hSafe.runIds_nodup
      , runNums_nodup := hSafe.runNums_nodup
      , entryIds_nodup := map_id_nodup_of_mapEntry (fun _ => rfl) hSafe.entryIds_nodup
      , net_nonneg := hSafe.net_nonneg
      , seals_valid := ?_
      , offCycle_bound := hSafe.offCycle_bound
      , onCycle_mono := hSafe.onCycle_mono
      , no_onCycle_after_unpaid := hSafe.no_onCycle_after_unpaid }
    intro en hMem rid hSeal
    dsimp only at hMem ⊢
    unfold mapEntry at hMem
    rw [List.mem_map] at hMem
    rcases hMem with ⟨x, hx, hEq⟩
    subst hEq
    cases hX : (x.id == eid) with
    | true =>
      simp only [hX, ↓reduceIte] at hSeal
      contradiction
    | false =>
      simp only [hX, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
      exact hSafe.seals_valid x hx rid hSeal

  | @deleteEntry eid _ _ _ _ _ _ _ =>
    refine
      { runIds_lt := hSafe.runIds_lt
      , runNums_lt := hSafe.runNums_lt
      , runIds_nodup := hSafe.runIds_nodup
      , runNums_nodup := hSafe.runNums_nodup
      , entryIds_nodup := map_id_nodup_of_mapEntry (fun _ => rfl) hSafe.entryIds_nodup
      , net_nonneg := hSafe.net_nonneg
      , seals_valid := ?_
      , offCycle_bound := hSafe.offCycle_bound
      , onCycle_mono := hSafe.onCycle_mono
      , no_onCycle_after_unpaid := hSafe.no_onCycle_after_unpaid }
    intro en hMem rid hSeal
    dsimp only at hMem ⊢
    unfold mapEntry at hMem
    rw [List.mem_map] at hMem
    rcases hMem with ⟨x, hx, hEq⟩
    subst hEq
    cases hX : (x.id == eid) with
    | true =>
      simp only [hX, ↓reduceIte] at hSeal ⊢
      exact hSafe.seals_valid x hx rid hSeal
    | false =>
      simp only [hX, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
      exact hSafe.seals_valid x hx rid hSeal

  | tamperSeal _ _ => exact hSafe

  | @createOnCycleRun g p payDate emps _ _ hNoUnpaidGroup hForward _ _ _ _ =>
    dsimp only [applyOnCycleRun]
    refine
      { runIds_lt := ?_
      , runNums_lt := ?_
      , runIds_nodup := ?_
      , runNums_nodup := ?_
      , entryIds_nodup := map_id_nodup_of_sealEntries hSafe.entryIds_nodup
      , net_nonneg := ?_
      , seals_valid := ?_
      , offCycle_bound := ?_
      , onCycle_mono := ?_
      , no_onCycle_after_unpaid := ?_ }
    · intro r hMem
      dsimp only at hMem ⊢
      cases hMem with
      | head => exact Nat.lt_succ_self _
      | tail _ hT => exact Nat.lt_succ_of_lt (hSafe.runIds_lt r hT)
    · intro r hMem
      dsimp only at hMem ⊢
      cases hMem with
      | head => exact Nat.lt_succ_self _
      | tail _ hT => exact Nat.lt_succ_of_lt (hSafe.runNums_lt r hT)
    · dsimp only
      simp only [List.map_cons, List.nodup_cons]
      refine ⟨?_, hSafe.runIds_nodup⟩
      intro hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨r, hr, hEq⟩
      exact Nat.ne_of_lt (hSafe.runIds_lt r hr) hEq
    · dsimp only
      simp only [List.map_cons, List.nodup_cons]
      refine ⟨?_, hSafe.runNums_nodup⟩
      intro hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨r, hr, hEq⟩
      exact Nat.ne_of_lt (hSafe.runNums_lt r hr) hEq
    · intro r hMem pair hPair
      dsimp only at hMem
      cases hMem with
      | head =>
        dsimp only at hPair
        rw [List.mem_map] at hPair
        rcases hPair with ⟨⟨e, res⟩, hRes, hEq⟩
        rw [List.mem_map] at hRes
        rcases hRes with ⟨e', _, hPairEq⟩
        injection hPairEq with hE hResEq
        subst hE; subst hResEq; subst hEq
        exact priceEmployeeOnCycle_net_nonneg payDateOf w p e' _
      | tail _ hT => exact hSafe.net_nonneg r hT pair hPair
    · intro en hMem rid hSeal
      dsimp only at hMem ⊢
      unfold sealEntries at hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, hEq⟩
      subst hEq
      cases hCont :
          ((w.entries.filter fun en =>
              en.active && emps.contains en.emp && en.runSeal.isNone &&
              (en.period == p ||
                ((w.amendments.filter fun a => a.carrier.isNone && a.emp == en.emp).map (·.period)).eraseDups.contains en.period)
            ).map (·.id)).contains x.id with
      | true =>
        simp only [hCont, ↓reduceIte] at hSeal ⊢
        cases hSeal
        refine ⟨_, List.mem_cons_self, rfl, ?_⟩
        rw [List.contains_iff_mem, List.mem_map] at hCont
        rcases hCont with ⟨y, hyF, hyId⟩
        rw [List.mem_filter] at hyF
        rcases hyF with ⟨hy, hyPred⟩
        have hYEq : y = x := nodup_map_inj hSafe.entryIds_nodup hy hx hyId
        rw [← hYEq]
        simp only [Bool.and_eq_true] at hyPred
        exact List.contains_iff_mem.mp hyPred.1.1.2
      | false =>
        simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
        rcases hSafe.seals_valid x hx rid hSeal with ⟨r, hr, hrId, hrEmp⟩
        exact ⟨r, List.mem_cons_of_mem _ hr, hrId, hrEmp⟩
    · intro r hMem hOff t hT
      dsimp only at hMem
      cases hMem with
      | head => simp at hOff
      | tail _ hTail => exact hSafe.offCycle_bound r hTail hOff t hT
    · intro r₁ hMem₁ r₂ hMem₂ hGrp hK₁ hK₂ hNum
      dsimp only at hMem₁ hMem₂
      cases hMem₁ with
      | head =>
        cases hMem₂ with
        | head => omega
        | tail _ hT₂ =>
          have := hSafe.runNums_lt r₂ hT₂
          dsimp only at hNum
          omega
      | tail _ hT₁ =>
        cases hMem₂ with
        | head =>
          dsimp only at hGrp ⊢
          exact hForward r₁ hT₁ hGrp hK₁
        | tail _ hT₂ => exact hSafe.onCycle_mono r₁ hT₁ r₂ hT₂ hGrp hK₁ hK₂ hNum
    · intro r₁ hMem₁ r₂ hMem₂ hGrp hUnp hK₂ hNum
      dsimp only at hMem₁ hMem₂
      cases hMem₁ with
      | head =>
        cases hMem₂ with
        | head => omega
        | tail _ hT₂ =>
          have := hSafe.runNums_lt r₂ hT₂
          dsimp only at hNum
          omega
      | tail _ hT₁ =>
        cases hMem₂ with
        | head =>
          dsimp only at hGrp
          exact hNoUnpaidGroup ⟨r₁, hT₁, hGrp, hUnp⟩
        | tail _ hT₂ => exact hSafe.no_onCycle_after_unpaid r₁ hT₁ r₂ hT₂ hGrp hUnp hK₂ hNum

  | @createOffCycleRun g p payDate emps carried offEids _ _ _ _ _ _ hCarriedOpen hOffEntriesValid hNonNeg =>
    dsimp only [applyOffCycleRun]
    refine
      { runIds_lt := ?_
      , runNums_lt := ?_
      , runIds_nodup := ?_
      , runNums_nodup := ?_
      , entryIds_nodup := map_id_nodup_of_sealEntries hSafe.entryIds_nodup
      , net_nonneg := ?_
      , seals_valid := ?_
      , offCycle_bound := ?_
      , onCycle_mono := ?_
      , no_onCycle_after_unpaid := ?_ }
    · intro r hMem
      dsimp only at hMem ⊢
      cases hMem with
      | head => exact Nat.lt_succ_self _
      | tail _ hT => exact Nat.lt_succ_of_lt (hSafe.runIds_lt r hT)
    · intro r hMem
      dsimp only at hMem ⊢
      cases hMem with
      | head => exact Nat.lt_succ_self _
      | tail _ hT => exact Nat.lt_succ_of_lt (hSafe.runNums_lt r hT)
    · dsimp only
      simp only [List.map_cons, List.nodup_cons]
      refine ⟨?_, hSafe.runIds_nodup⟩
      intro hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨r, hr, hEq⟩
      exact Nat.ne_of_lt (hSafe.runIds_lt r hr) hEq
    · dsimp only
      simp only [List.map_cons, List.nodup_cons]
      refine ⟨?_, hSafe.runNums_nodup⟩
      intro hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨r, hr, hEq⟩
      exact Nat.ne_of_lt (hSafe.runNums_lt r hr) hEq
    · intro r hMem pair hPair
      dsimp only at hMem
      cases hMem with
      | head =>
        dsimp only at hPair
        rw [List.mem_map] at hPair
        rcases hPair with ⟨e, hE, hEq⟩
        subst hEq
        dsimp only
        have h1 :
            List.map (fun (x : PayslipLine) => x.amount)
              (List.filter (fun (l : PayslipLine) => l.emp == e) (buildCarriedLines payDateOf w carried)) =
            List.map (fun (x : PayslipLine) => x.amount)
              (buildCarriedLines payDateOf w (List.filter (fun t => t.1 == e) carried)) := by
          unfold buildCarriedLines
          rw [List.filter_map]
          rfl
        have h2 :
            List.map (fun (x : PayslipLine) => x.amount)
              (List.filter (fun (l : PayslipLine) => l.emp == e)
                (List.map (fun (en : Entry) =>
                    ({ emp := en.emp, targetPeriod := p, amount := en.amount, isOffCycleOwn := true } : PayslipLine))
                  (List.filter (fun (en : Entry) => offEids.contains en.id) w.entries))) =
            List.map (fun (x : Entry) => x.amount)
              (List.filter (fun (en : Entry) => offEids.contains en.id && en.emp == e) w.entries) := by
          rw [List.filter_map, List.map_map, List.filter_filter]
          congr 1
          apply List.filter_congr
          intro en _
          exact Bool.and_comm _ _
        rw [h1, h2]
        exact hNonNeg e hE
      | tail _ hT => exact hSafe.net_nonneg r hT pair hPair
    · intro en hMem rid hSeal
      dsimp only at hMem ⊢
      unfold sealEntries at hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, hEq⟩
      subst hEq
      cases hCont : (offEids ++ (w.entries.filter fun en =>
          en.active && en.runSeal.isNone &&
          carried.any fun t => t.1 == en.emp && t.2.2 == en.period).map (·.id)).contains x.id with
      | true =>
        simp only [hCont, ↓reduceIte] at hSeal ⊢
        cases hSeal
        refine ⟨_, List.mem_cons_self, rfl, ?_⟩
        rw [List.contains_iff_mem, List.mem_append] at hCont
        rcases hCont with hInOff | hInCar
        · rcases hOffEntriesValid x.id hInOff with ⟨y, hy, hyId, _, _, hyEmp⟩
          have hYEq : y = x := nodup_map_inj hSafe.entryIds_nodup hy hx hyId
          rw [← hYEq]
          exact hyEmp
        · rw [List.mem_map] at hInCar
          rcases hInCar with ⟨y, hyF, hyId⟩
          rw [List.mem_filter] at hyF
          have hYEq : y = x := nodup_map_inj hSafe.entryIds_nodup hyF.1 hx hyId
          subst hYEq
          have hP := hyF.2
          simp only [Bool.and_eq_true, List.any_eq_true, beq_iff_eq] at hP
          rcases hP.2 with ⟨t, ht, hTE, _⟩
          rcases hCarriedOpen t ht with ⟨_, _, _, _, hInE, _⟩
          exact hTE ▸ hInE
      | false =>
        simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
        rcases hSafe.seals_valid x hx rid hSeal with ⟨r, hr, hrId, hrEmp⟩
        exact ⟨r, List.mem_cons_of_mem _ hr, hrId, hrEmp⟩
    · intro r hMem hOff t hT
      dsimp only at hMem
      cases hMem with
      | head =>
        rcases hCarriedOpen t hT with ⟨_, _, _, _, _, hLe⟩
        exact hLe
      | tail _ hTail => exact hSafe.offCycle_bound r hTail hOff t hT
    · intro r₁ hMem₁ r₂ hMem₂ hGrp hK₁ hK₂ hNum
      dsimp only at hMem₁ hMem₂
      cases hMem₁ with
      | head => simp at hK₁
      | tail _ hT₁ =>
        cases hMem₂ with
        | head => simp at hK₂
        | tail _ hT₂ => exact hSafe.onCycle_mono r₁ hT₁ r₂ hT₂ hGrp hK₁ hK₂ hNum
    · intro r₁ hMem₁ r₂ hMem₂ hGrp hUnp hK₂ hNum
      dsimp only at hMem₁ hMem₂
      cases hMem₁ with
      | head =>
        cases hMem₂ with
        | head => omega
        | tail _ hT₂ =>
          have := hSafe.runNums_lt r₂ hT₂
          dsimp only at hNum
          omega
      | tail _ hT₁ =>
        cases hMem₂ with
        | head => simp at hK₂
        | tail _ hT₂ => exact hSafe.no_onCycle_after_unpaid r₁ hT₁ r₂ hT₂ hGrp hUnp hK₂ hNum

  | @payRun payRid _ _ _ _ _ =>
    refine
      { runIds_lt := ?_
      , runNums_lt := ?_
      , runIds_nodup := runIds_nodup_of_pay hSafe.runIds_nodup
      , runNums_nodup := runNums_nodup_of_pay hSafe.runNums_nodup
      , entryIds_nodup := hSafe.entryIds_nodup
      , net_nonneg := ?_
      , seals_valid := ?_
      , offCycle_bound := ?_
      , onCycle_mono := ?_
      , no_onCycle_after_unpaid := ?_ }
    · intro r hMem
      dsimp only at hMem ⊢
      rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, hEq⟩
      subst hEq
      split <;> exact hSafe.runIds_lt x hx
    · intro r hMem
      dsimp only at hMem ⊢
      rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, hEq⟩
      subst hEq
      split <;> exact hSafe.runNums_lt x hx
    · intro r hMem pair hPair
      dsimp only at hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, hEq⟩
      subst hEq
      split at hPair <;> exact hSafe.net_nonneg x hx pair hPair
    · intro en hMem rid' hSeal
      dsimp only at hMem ⊢
      rcases hSafe.seals_valid en hMem rid' hSeal with ⟨r, hr, hrId, hrEmp⟩
      refine ⟨if r.id == payRid then { r with state := .paid } else r, ?_, ?_, ?_⟩
      · exact List.mem_map.mpr ⟨r, hr, rfl⟩
      · split <;> exact hrId
      · split <;> exact hrEmp
    · intro r hMem hOff t hT
      dsimp only at hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, hEq⟩
      subst hEq
      by_cases hX : (x.id == payRid) = true <;>
        simp only [hX, ↓reduceIte] at hOff hT ⊢ <;>
        exact hSafe.offCycle_bound x hx hOff t hT
    · intro r₁ hMem₁ r₂ hMem₂ hGrp hK₁ hK₂ hNum
      dsimp only at hMem₁ hMem₂
      rw [List.mem_map] at hMem₁ hMem₂
      rcases hMem₁ with ⟨x₁, hx₁, hEq₁⟩
      rcases hMem₂ with ⟨x₂, hx₂, hEq₂⟩
      subst hEq₁; subst hEq₂
      by_cases h1 : (x₁.id == payRid) = true <;> by_cases h2 : (x₂.id == payRid) = true <;>
        simp only [h1, h2, ↓reduceIte] at hGrp hK₁ hK₂ hNum ⊢ <;>
        exact hSafe.onCycle_mono x₁ hx₁ x₂ hx₂ hGrp hK₁ hK₂ hNum
    · intro r₁ hMem₁ r₂ hMem₂ hGrp hUnp hK₂ hNum
      dsimp only at hMem₁ hMem₂
      rw [List.mem_map] at hMem₁ hMem₂
      rcases hMem₁ with ⟨x₁, hx₁, hEq₁⟩
      rcases hMem₂ with ⟨x₂, hx₂, hEq₂⟩
      subst hEq₁; subst hEq₂
      by_cases h1 : (x₁.id == payRid) = true
      · simp only [h1, ↓reduceIte] at hUnp
        contradiction
      · by_cases h2 : (x₂.id == payRid) = true <;>
          simp only [h1, h2, ↓reduceIte] at hGrp hUnp hK₂ hNum <;>
          exact hSafe.no_onCycle_after_unpaid x₁ hx₁ x₂ hx₂ hGrp hUnp hK₂ hNum

  | @deleteUnpaidRun delRid delRun _ hId _ _ =>
    dsimp only [applyDeleteUnpaidRun]
    refine
      { runIds_lt := fun r hMem => hSafe.runIds_lt r (List.mem_filter.mp hMem).1
      , runNums_lt := fun r hMem => hSafe.runNums_lt r (List.mem_filter.mp hMem).1
      , runIds_nodup := nodup_filter_map _ Run.id _ hSafe.runIds_nodup
      , runNums_nodup := nodup_filter_map _ Run.runNumber _ hSafe.runNums_nodup
      , entryIds_nodup := map_id_nodup_of_unsealByRun hSafe.entryIds_nodup
      , net_nonneg := fun r hMem => hSafe.net_nonneg r (List.mem_filter.mp hMem).1
      , seals_valid := ?_
      , offCycle_bound := fun r hMem => hSafe.offCycle_bound r (List.mem_filter.mp hMem).1
      , onCycle_mono := fun r₁ h₁ r₂ h₂ =>
          hSafe.onCycle_mono r₁ (List.mem_filter.mp h₁).1 r₂ (List.mem_filter.mp h₂).1
      , no_onCycle_after_unpaid := fun r₁ h₁ r₂ h₂ =>
          hSafe.no_onCycle_after_unpaid r₁ (List.mem_filter.mp h₁).1 r₂ (List.mem_filter.mp h₂).1 }
    intro en hMem rid' hSeal
    dsimp only at hMem ⊢
    unfold unsealByRun at hMem
    rw [List.mem_map] at hMem
    rcases hMem with ⟨x, hx, hEq⟩
    subst hEq
    cases hS : (x.runSeal == some delRun.id) with
    | true =>
      simp only [hS, ↓reduceIte] at hSeal
      contradiction
    | false =>
      simp only [hS, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
      rcases hSafe.seals_valid x hx rid' hSeal with ⟨r', hr', hrId, hrEmp⟩
      refine ⟨r', List.mem_filter.mpr ⟨hr', ?_⟩, hrId, hrEmp⟩
      simp only [bne_iff_ne, ne_eq]
      intro hEqId
      have hTrue : (x.runSeal == some delRun.id) = true := by
        rw [hSeal, ← hrId, hEqId]
        simp
      rw [hS] at hTrue
      contradiction

  | @submitApprovalMove _ en _ _ _ _ _ _ _ _ _ _ =>
    dsimp only [applySubmitApproval]
    refine
      { runIds_lt := hSafe.runIds_lt
      , runNums_lt := hSafe.runNums_lt
      , runIds_nodup := hSafe.runIds_nodup
      , runNums_nodup := hSafe.runNums_nodup
      , entryIds_nodup := map_id_nodup_of_mapEntry (fun _ => rfl) hSafe.entryIds_nodup
      , net_nonneg := hSafe.net_nonneg
      , seals_valid := ?_
      , offCycle_bound := hSafe.offCycle_bound
      , onCycle_mono := hSafe.onCycle_mono
      , no_onCycle_after_unpaid := hSafe.no_onCycle_after_unpaid }
    intro en' hMem rid hSeal
    dsimp only at hMem ⊢
    unfold mapEntry at hMem
    rw [List.mem_map] at hMem
    rcases hMem with ⟨x, hx, hEq⟩
    subst hEq
    cases hX : (x.id == en.id) with
    | true =>
      simp only [hX, ↓reduceIte] at hSeal
      contradiction
    | false =>
      simp only [hX, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
      exact hSafe.seals_valid x hx rid hSeal

  | @rejectApproval eid ap hApMem hApId =>
    refine
      { runIds_lt := hSafe.runIds_lt
      , runNums_lt := hSafe.runNums_lt
      , runIds_nodup := hSafe.runIds_nodup
      , runNums_nodup := hSafe.runNums_nodup
      , entryIds_nodup := map_id_nodup_of_mapEntry (fun _ => rfl) hSafe.entryIds_nodup
      , net_nonneg := hSafe.net_nonneg
      , seals_valid := ?_
      , offCycle_bound := hSafe.offCycle_bound
      , onCycle_mono := hSafe.onCycle_mono
      , no_onCycle_after_unpaid := hSafe.no_onCycle_after_unpaid }
    intro en hMem rid hSeal
    dsimp only at hMem ⊢
    unfold mapEntry at hMem
    rw [List.mem_map] at hMem
    rcases hMem with ⟨x, hx, hEq⟩
    subst hEq
    cases hX : (x.id == eid) with
    | true =>
      simp only [hX, ↓reduceIte] at hSeal ⊢
      have hIdEq : x.id = eid := beq_iff_eq.mp hX
      have hEmpEq := hApEmpMatch ap hApMem x hx (by rw [hIdEq, hApId])
      rcases hApSeals ap hApMem rid hSeal with ⟨r, hr, hrId, hrEmp⟩
      refine ⟨r, hr, hrId, ?_⟩
      simpa [hEmpEq] using hrEmp
    | false =>
      simp only [hX, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
      exact hSafe.seals_valid x hx rid hSeal

  | approveApproval _ _ _ _ => exact { hSafe with }
  | createTerms _ _ _ => exact { hSafe with }
  | deleteTerms _ _ _ _ => exact { hSafe with }
  | fulfillRecovery _ _ _ => exact { hSafe with }

/-- Combined invariant including pending-approval seal validity (so rejection always restores valid seals). -/
def SafeWithApprovals (w : World) : Prop :=
  SafeWorld w ∧
  (∀ ap ∈ w.approvals, ∀ rid, ap.beforeSeal = some rid → ∃ r ∈ w.runs, r.id = rid ∧ ap.emp ∈ r.employees) ∧
  (∀ ap ∈ w.approvals, ∀ r ∈ w.runs, r.state = .unpaid → ap.beforeSeal ≠ some r.id) ∧
  (∀ ap ∈ w.approvals, ∀ en ∈ w.entries, en.id = ap.entryId → en.emp = ap.emp) ∧
  (∀ ap ∈ w.approvals, ∃ en ∈ w.entries, en.id = ap.entryId)

theorem safeWithApprovals_empty : SafeWithApprovals World.empty :=
  ⟨safeWorld_empty, by simp [World.empty], by simp [World.empty], by simp [World.empty], by simp [World.empty]⟩

theorem safeWithApprovals_step
    {payDateOf : Period → Date} {w w' : World} {act : Action}
    (hInv : SafeWithApprovals w) (hStep : Step payDateOf w act w') :
    SafeWithApprovals w' := by
  rcases hInv with ⟨hSafe, hApSeals, hApNotUnpaid, hApEmpMatch, hApEntryExists⟩
  refine ⟨safeWorld_step hSafe hStep hApSeals hApEmpMatch, ?_, ?_, ?_, ?_⟩
  · cases hStep with
    | createOnCycleRun _ _ _ _ _ _ _ _ =>
      dsimp only [applyOnCycleRun]
      intro ap hMem rid hSeal
      rcases hApSeals ap hMem rid hSeal with ⟨r, hr, hrId, hrEmp⟩
      exact ⟨r, List.mem_cons_of_mem _ hr, hrId, hrEmp⟩
    | createOffCycleRun _ _ _ _ _ _ _ _ _ =>
      dsimp only [applyOffCycleRun]
      intro ap hMem rid hSeal
      rcases hApSeals ap hMem rid hSeal with ⟨r, hr, hrId, hrEmp⟩
      exact ⟨r, List.mem_cons_of_mem _ hr, hrId, hrEmp⟩
    | @payRun payRid _ _ _ _ _ =>
      intro ap hMem rid hSeal
      dsimp only at hMem ⊢
      rcases hApSeals ap hMem rid hSeal with ⟨r, hr, hrId, hrEmp⟩
      refine ⟨if r.id == payRid then { r with state := .paid } else r,
              List.mem_map.mpr ⟨r, hr, rfl⟩, ?_, ?_⟩
      · split <;> exact hrId
      · split <;> exact hrEmp
    | @deleteUnpaidRun delRid delRun hRMem _ hUnp _ =>
      dsimp only [applyDeleteUnpaidRun]
      intro ap hMem rid hSeal
      rcases hApSeals ap hMem rid hSeal with ⟨r', hr', hrId, hrEmp⟩
      refine ⟨r', List.mem_filter.mpr ⟨hr', ?_⟩, hrId, hrEmp⟩
      simp only [bne_iff_ne, ne_eq]
      intro hEq
      have hSame : ap.beforeSeal = some delRun.id := by rw [hSeal, ← hrId, hEq]
      exact hApNotUnpaid ap hMem delRun hRMem hUnp hSame
    | submitApprovalMove hEnMem _ _ _ _ _ _ =>
      dsimp only [applySubmitApproval]
      intro ap hMem rid hSeal
      cases hMem with
      | head => exact hSafe.seals_valid _ hEnMem rid hSeal
      | tail _ hT => exact hApSeals ap hT rid hSeal
    | rejectApproval _ _ =>
      intro ap hMem rid hSeal
      dsimp only at hMem ⊢
      exact hApSeals ap (List.mem_filter.mp hMem).1 rid hSeal
    | approveApproval _ _ _ _ =>
      intro ap hMem rid hSeal
      dsimp only at hMem ⊢
      exact hApSeals ap (List.mem_filter.mp hMem).1 rid hSeal
    | _ => exact hApSeals
  · cases hStep with
    | createOnCycleRun _ _ _ _ _ _ _ _ =>
      dsimp only [applyOnCycleRun]
      intro ap hMem r hRMem hUnp hEq
      cases hRMem with
      | head =>
        dsimp only at hEq
        rcases hApSeals ap hMem w.nextRunId hEq with ⟨rOld, hOld, hOldId, _⟩
        exact Nat.ne_of_lt (hSafe.runIds_lt rOld hOld) hOldId
      | tail _ hT => exact hApNotUnpaid ap hMem r hT hUnp hEq
    | createOffCycleRun _ _ _ _ _ _ _ _ _ =>
      dsimp only [applyOffCycleRun]
      intro ap hMem r hRMem hUnp hEq
      cases hRMem with
      | head =>
        dsimp only at hEq
        rcases hApSeals ap hMem w.nextRunId hEq with ⟨rOld, hOld, hOldId, _⟩
        exact Nat.ne_of_lt (hSafe.runIds_lt rOld hOld) hOldId
      | tail _ hT => exact hApNotUnpaid ap hMem r hT hUnp hEq
    | @payRun payRid _ _ _ _ _ =>
      intro ap hMem r hRMem hUnp hEq
      dsimp only at hMem hRMem
      rw [List.mem_map] at hRMem
      rcases hRMem with ⟨x, hx, hXEq⟩
      subst hXEq
      cases hX : (x.id == payRid) with
      | true =>
        simp only [hX, ↓reduceIte] at hUnp
        contradiction
      | false =>
        simp only [hX, Bool.false_eq_true, ↓reduceIte] at hUnp hEq
        exact hApNotUnpaid ap hMem x hx hUnp hEq
    | deleteUnpaidRun _ _ _ _ =>
      dsimp only [applyDeleteUnpaidRun]
      intro ap hMem r hRMem hUnp hEq
      exact hApNotUnpaid ap hMem r (List.mem_filter.mp hRMem).1 hUnp hEq
    | submitApprovalMove hEnMem _ _ hNotHeldOld _ _ _ =>
      dsimp only [applySubmitApproval]
      intro ap hMem r hRMem hUnp hEq
      cases hMem with
      | head =>
        dsimp only at hEq
        rcases hSafe.seals_valid _ hEnMem r.id hEq with ⟨r', hr', hrId', hrEmp'⟩
        have hREq : r' = r := nodup_map_inj hSafe.runIds_nodup hr' hRMem hrId'
        subst hREq
        exact hNotHeldOld ⟨r', hRMem, hUnp, hrEmp', Or.inr (Or.inl hEq)⟩
      | tail _ hT => exact hApNotUnpaid ap hT r hRMem hUnp hEq
    | rejectApproval _ _ =>
      intro ap hMem r hRMem hUnp hEq
      dsimp only at hMem hRMem
      exact hApNotUnpaid ap (List.mem_filter.mp hMem).1 r hRMem hUnp hEq
    | approveApproval _ _ _ _ =>
      intro ap hMem r hRMem hUnp hEq
      dsimp only at hMem hRMem
      exact hApNotUnpaid ap (List.mem_filter.mp hMem).1 r hRMem hUnp hEq
    | _ => exact hApNotUnpaid
  · cases hStep with
    | createEntry hFresh _ _ _ _ =>
      intro ap hMem en hEn hId
      dsimp only at hMem hEn
      cases hEn with
      | head =>
        rcases hApEntryExists ap hMem with ⟨x, hx, hxId⟩
        exact absurd (hxId.trans hId.symm) (hFresh x hx)
      | tail _ hT => exact hApEmpMatch ap hMem en hT hId
    | @editEntry eid _ _ _ _ _ _ _ _ =>
      intro ap hMem en hEn hId
      dsimp only at hMem hEn
      unfold mapEntry at hEn
      rw [List.mem_map] at hEn
      rcases hEn with ⟨x, hx, hEq⟩
      subst hEq
      by_cases hX : (x.id == eid) = true <;>
        simp only [hX, ↓reduceIte] at hId ⊢ <;>
        exact hApEmpMatch ap hMem x hx hId
    | @moveEntryDate eid _ _ _ _ _ _ _ _ _ _ =>
      intro ap hMem en hEn hId
      dsimp only at hMem hEn
      unfold mapEntry at hEn
      rw [List.mem_map] at hEn
      rcases hEn with ⟨x, hx, hEq⟩
      subst hEq
      by_cases hX : (x.id == eid) = true <;>
        simp only [hX, ↓reduceIte] at hId ⊢ <;>
        exact hApEmpMatch ap hMem x hx hId
    | @deleteEntry eid _ _ _ _ _ _ _ =>
      intro ap hMem en hEn hId
      dsimp only at hMem hEn
      unfold mapEntry at hEn
      rw [List.mem_map] at hEn
      rcases hEn with ⟨x, hx, hEq⟩
      subst hEq
      by_cases hX : (x.id == eid) = true <;>
        simp only [hX, ↓reduceIte] at hId ⊢ <;>
        exact hApEmpMatch ap hMem x hx hId
    | @createOnCycleRun _ p _ emps _ _ _ _ _ _ _ _ =>
      dsimp only [applyOnCycleRun]
      intro ap hMem en hEn hId
      unfold sealEntries at hEn
      rw [List.mem_map] at hEn
      rcases hEn with ⟨x, hx, hEq⟩
      subst hEq
      by_cases hCont :
          ((w.entries.filter fun en =>
              en.active && emps.contains en.emp && en.runSeal.isNone &&
              (en.period == p ||
                ((w.amendments.filter fun a => a.carrier.isNone && a.emp == en.emp).map (·.period)).eraseDups.contains en.period)
            ).map (·.id)).contains x.id = true <;>
        simp only [hCont, ↓reduceIte] at hId ⊢ <;>
        exact hApEmpMatch ap hMem x hx hId
    | @createOffCycleRun _ _ _ _ carried offEids _ _ _ _ _ _ _ _ _ =>
      dsimp only [applyOffCycleRun]
      intro ap hMem en hEn hId
      unfold sealEntries at hEn
      rw [List.mem_map] at hEn
      rcases hEn with ⟨x, hx, hEq⟩
      subst hEq
      by_cases hCont : (offEids ++ (w.entries.filter fun en =>
          en.active && en.runSeal.isNone &&
          carried.any fun t => t.1 == en.emp && t.2.2 == en.period).map (·.id)).contains x.id = true <;>
        simp only [hCont, ↓reduceIte] at hId ⊢ <;>
        exact hApEmpMatch ap hMem x hx hId
    | @deleteUnpaidRun _ delRun _ _ _ _ =>
      dsimp only [applyDeleteUnpaidRun]
      intro ap hMem en hEn hId
      unfold unsealByRun at hEn
      rw [List.mem_map] at hEn
      rcases hEn with ⟨x, hx, hEq⟩
      subst hEq
      by_cases hS : (x.runSeal == some delRun.id) = true <;>
        simp only [hS, ↓reduceIte] at hId ⊢ <;>
        exact hApEmpMatch ap hMem x hx hId
    | @submitApprovalMove _ enSrc _ _ _ hEnMem _ _ _ _ _ _ =>
      dsimp only [applySubmitApproval]
      intro ap hMem en hEn hId
      unfold mapEntry at hEn
      rw [List.mem_map] at hEn
      rcases hEn with ⟨x, hx, hEq⟩
      subst hEq
      cases hMem with
      | head =>
        by_cases hX : (x.id == enSrc.id) = true <;>
          simp only [hX, ↓reduceIte] at hId ⊢ <;>
          exact congrArg Entry.emp (nodup_map_inj hSafe.entryIds_nodup hx hEnMem hId)
      | tail _ hT =>
        by_cases hX : (x.id == enSrc.id) = true <;>
          simp only [hX, ↓reduceIte] at hId ⊢ <;>
          exact hApEmpMatch ap hT x hx hId
    | @rejectApproval eid _ _ _ =>
      intro ap hMem en hEn hId
      dsimp only at hMem hEn
      unfold mapEntry at hEn
      rw [List.mem_map] at hEn
      rcases hEn with ⟨x, hx, hEq⟩
      subst hEq
      by_cases hX : (x.id == eid) = true <;>
        simp only [hX, ↓reduceIte] at hId ⊢ <;>
        exact hApEmpMatch ap (List.mem_filter.mp hMem).1 x hx hId
    | approveApproval _ _ _ _ =>
      intro ap hMem en hEn hId
      dsimp only at hMem hEn
      exact hApEmpMatch ap (List.mem_filter.mp hMem).1 en hEn hId
    | _ => exact hApEmpMatch
  · cases hStep with
    | createEntry _ _ _ _ _ =>
      intro ap hMem
      dsimp only at hMem ⊢
      rcases hApEntryExists ap hMem with ⟨x, hx, hxId⟩
      exact ⟨x, List.mem_cons_of_mem _ hx, hxId⟩
    | editEntry _ _ _ _ _ _ =>
      intro ap hMem
      dsimp only at hMem ⊢
      rcases hApEntryExists ap hMem with ⟨x, hx, hxId⟩
      refine ⟨_, List.mem_map.mpr ⟨x, hx, rfl⟩, ?_⟩
      dsimp only
      split <;> exact hxId
    | moveEntryDate _ _ _ _ _ _ _ =>
      intro ap hMem
      dsimp only at hMem ⊢
      rcases hApEntryExists ap hMem with ⟨x, hx, hxId⟩
      refine ⟨_, List.mem_map.mpr ⟨x, hx, rfl⟩, ?_⟩
      dsimp only
      split <;> exact hxId
    | deleteEntry _ _ _ _ _ _ =>
      intro ap hMem
      dsimp only at hMem ⊢
      rcases hApEntryExists ap hMem with ⟨x, hx, hxId⟩
      refine ⟨_, List.mem_map.mpr ⟨x, hx, rfl⟩, ?_⟩
      dsimp only
      split <;> exact hxId
    | createOnCycleRun _ _ _ _ _ _ _ _ =>
      dsimp only [applyOnCycleRun]
      intro ap hMem
      rcases hApEntryExists ap hMem with ⟨x, hx, hxId⟩
      refine ⟨_, List.mem_map.mpr ⟨x, hx, rfl⟩, ?_⟩
      split <;> exact hxId
    | createOffCycleRun _ _ _ _ _ _ _ _ _ =>
      dsimp only [applyOffCycleRun]
      intro ap hMem
      rcases hApEntryExists ap hMem with ⟨x, hx, hxId⟩
      refine ⟨_, List.mem_map.mpr ⟨x, hx, rfl⟩, ?_⟩
      split <;> exact hxId
    | deleteUnpaidRun _ _ _ _ =>
      dsimp only [applyDeleteUnpaidRun]
      intro ap hMem
      rcases hApEntryExists ap hMem with ⟨x, hx, hxId⟩
      refine ⟨_, List.mem_map.mpr ⟨x, hx, rfl⟩, ?_⟩
      split <;> exact hxId
    | submitApprovalMove hEnMem _ _ _ _ _ _ =>
      dsimp only [applySubmitApproval]
      intro ap hMem
      cases hMem with
      | head =>
        refine ⟨_, List.mem_map.mpr ⟨_, hEnMem, rfl⟩, ?_⟩
        dsimp only
        split <;> rfl
      | tail _ hT =>
        rcases hApEntryExists ap hT with ⟨x, hx, hxId⟩
        refine ⟨_, List.mem_map.mpr ⟨x, hx, rfl⟩, ?_⟩
        dsimp only
        split <;> exact hxId
    | rejectApproval _ _ =>
      intro ap hMem
      dsimp only at hMem ⊢
      rcases hApEntryExists ap (List.mem_filter.mp hMem).1 with ⟨x, hx, hxId⟩
      refine ⟨_, List.mem_map.mpr ⟨x, hx, rfl⟩, ?_⟩
      dsimp only
      split <;> exact hxId
    | approveApproval _ _ _ _ =>
      intro ap hMem
      dsimp only at hMem ⊢
      exact hApEntryExists ap (List.mem_filter.mp hMem).1
    | _ => exact hApEntryExists

/-- Master Reachability Safety Theorem: EVERY reachable world satisfies `SafeWithApprovals`! -/
theorem reachable_safe {payDateOf : Period → Date} {w : World}
    (hReach : Reachable payDateOf w) : SafeWithApprovals w := by
  induction hReach with
  | init => exact safeWithApprovals_empty
  | step _ hStep ih => exact safeWithApprovals_step ih hStep

/-! ### 6. Draft delete exact invertibility & Approval exact equivalence (R12) -/

/-- Deleting a just-created `UNPAID` `OFF_CYCLE` run restores the EXACT prior `runs`, `entries` (all seals),
    and `amendments` (all carried amendments reopened)! -/
theorem draft_offCycle_delete_exact_inverse
    (payDateOf : Period → Date) (w : World) (hSafe : SafeWorld w)
    (g : GroupId) (p : Period) (payDate : Date)
    (emps : List EmpId) (carried : List (EmpId × GroupId × Period)) (offEids : List EntryId)
    (hOffUnsealed : ∀ eid ∈ offEids, ∀ en ∈ w.entries, en.id = eid → en.runSeal = none)
    (hNoPriorCarrier : ∀ a ∈ w.amendments, a.carrier ≠ some w.nextRunId) :
    let w1 := applyOffCycleRun payDateOf w g p payDate emps carried offEids
    let newRun := w1.runs.head (by dsimp [w1, applyOffCycleRun]; exact List.cons_ne_nil _ _)
    let w2 := applyDeleteUnpaidRun w1 newRun
    w2.runs = w.runs ∧ w2.entries = w.entries ∧ w2.amendments = w.amendments := by
  dsimp only [applyOffCycleRun, applyDeleteUnpaidRun]
  simp only [List.head_cons]
  refine ⟨?_, ?_, ?_⟩
  · simp only [List.filter_cons, bne_self_eq_false, Bool.false_eq_true, ↓reduceIte]
    apply List.filter_eq_self.mpr
    intro r hr
    simp only [bne_iff_ne, ne_eq]
    exact Nat.ne_of_lt (hSafe.runIds_lt r hr)
  · unfold unsealByRun sealEntries
    rw [List.map_map]
    conv => rhs; rw [← List.map_id w.entries]
    apply List.map_congr_left
    intro en hEn
    dsimp only [Function.comp_apply, id_eq]
    cases hCont : (offEids ++ (w.entries.filter fun en_1 =>
        en_1.active && en_1.runSeal.isNone &&
        carried.any fun t => t.1 == en_1.emp && t.2.2 == en_1.period).map (·.id)).contains en.id with
    | true =>
      have hCont' := hCont
      rw [List.contains_iff_mem, List.mem_append] at hCont'
      have hSealNone : en.runSeal = none := by
        rcases hCont' with hOff | hCar
        · exact hOffUnsealed en.id hOff en hEn rfl
        · rw [List.mem_map] at hCar
          rcases hCar with ⟨y, hyF, hyId⟩
          rw [List.mem_filter] at hyF
          have hYEq : y = en := nodup_map_inj hSafe.entryIds_nodup hyF.1 hEn hyId
          subst hYEq
          have hP := hyF.2
          simp only [Bool.and_eq_true, Option.isNone_iff_eq_none] at hP
          exact hP.1.2
      cases en; simp at hSealNone ⊢; exact hSealNone.symm
    | false =>
      cases hS : en.runSeal with
      | none => simp [hS]
      | some rid =>
        rcases hSafe.seals_valid en hEn rid hS with ⟨r, hr, hrId, _⟩
        have hNe : rid ≠ w.nextRunId := hrId ▸ Nat.ne_of_lt (hSafe.runIds_lt r hr)
        simp [hS, hNe]
  · have hKeepAll :
        ∀ (xs : List Amendment),
          List.filter (fun a => !(a.carrier.isNone && ([] : List EmpId).contains a.emp && a.group == g && a.period == p)) xs = xs := by
      intro xs
      apply List.filter_eq_self.mpr
      intro a _
      simp
    rw [hKeepAll]
    unfold reopenAmendmentsByRun closeAmendments
    rw [List.map_map]
    conv => rhs; rw [← List.map_id w.amendments]
    apply List.map_congr_left
    intro a hA
    dsimp only [Function.comp_apply, id_eq]
    cases hCar : a.carrier with
    | none =>
      cases hCont : carried.contains (a.emp, a.group, a.period) with
      | true => cases a; simp at hCar ⊢; exact hCar.symm
      | false => simp [hCar]
    | some rid =>
      have hNe : rid ≠ w.nextRunId := by
        intro hEq
        exact hNoPriorCarrier a hA (by rw [hCar, hEq])
      simp [hCar, hNe]

/-- Helper for `draft_onCycle_delete_exact_inverse`: dropping deferred amendments and reopening carried ones restores `ams`. -/
private theorem draft_onCycle_delete_amendments
    (ams : List Amendment) (defEmps : List EmpId) (carriedTriples : List (EmpId × GroupId × Period))
    (g : GroupId) (p : Period) (rid : RunId)
    (hNoOpenAtP : ∀ a ∈ ams, a.carrier = none → a.group = g → a.period ≠ p)
    (hNoPriorCarrier : ∀ a ∈ ams, a.carrier ≠ some rid) :
    reopenAmendmentsByRun
      (List.filter
        (fun (a : Amendment) => !(a.carrier.isNone && defEmps.contains a.emp && a.group == g && a.period == p))
        (List.map (fun e => ({ emp := e, group := g, period := p, carrier := none } : Amendment)) defEmps ++
          closeAmendments ams carriedTriples rid))
      rid = ams := by
  rw [List.filter_append]
  have hDropDef :
      List.filter
        (fun (a : Amendment) => !(a.carrier.isNone && defEmps.contains a.emp && a.group == g && a.period == p))
        (List.map (fun e => ({ emp := e, group := g, period := p, carrier := none } : Amendment)) defEmps) = [] := by
    apply List.filter_eq_nil_iff.mpr
    intro a hMem
    rw [List.mem_map] at hMem
    rcases hMem with ⟨e, hE, hEq⟩
    subst hEq
    simp [hE]
  rw [hDropDef, List.nil_append]
  have hKeepClosed :
      List.filter
        (fun (a : Amendment) => !(a.carrier.isNone && defEmps.contains a.emp && a.group == g && a.period == p))
        (closeAmendments ams carriedTriples rid) =
      closeAmendments ams carriedTriples rid := by
    apply List.filter_eq_self.mpr
    intro a hMem
    unfold closeAmendments at hMem
    rw [List.mem_map] at hMem
    rcases hMem with ⟨x, hx, hEq⟩
    subst hEq
    cases hOpen : (x.carrier.isNone && carriedTriples.contains (x.emp, x.group, x.period)) with
    | true =>
      simp only [↓reduceIte]
      simp
    | false =>
      simp only [Bool.false_eq_true, ↓reduceIte]
      cases hCar : x.carrier with
      | some _ => simp
      | none =>
        by_cases hGrp : x.group = g
        · have hNeP := hNoOpenAtP x hx hCar hGrp
          simp [hNeP]
        · simp [hGrp]
  rw [hKeepClosed]
  unfold reopenAmendmentsByRun closeAmendments
  rw [List.map_map]
  conv => rhs; rw [← List.map_id ams]
  apply List.map_congr_left
  intro a hA
  dsimp only [Function.comp_apply, id_eq]
  cases hCar : a.carrier with
  | none =>
    cases hCont : carriedTriples.contains (a.emp, a.group, a.period) with
    | true => cases a; simp at hCar ⊢; exact hCar.symm
    | false => simp [hCar]
  | some r =>
    have hNe : r ≠ rid := by
      intro hEq
      exact hNoPriorCarrier a hA (by rw [hCar, hEq])
    simp [hCar, hNe]

/-- Deleting a just-created `UNPAID` `ON_CYCLE` run restores the EXACT prior `runs`, `entries` (all seals),
    and `amendments` (including removing any `deferredAms` created for `p` and reopening carried amendments)! -/
theorem draft_onCycle_delete_exact_inverse
    (payDateOf : Period → Date) (w : World) (hSafe : SafeWorld w)
    (g : GroupId) (p : Period) (payDate : Date) (emps : List EmpId)
    (hNoOpenAtP : ∀ a ∈ w.amendments, a.carrier = none → a.group = g → a.period ≠ p)
    (hNoPriorCarrier : ∀ a ∈ w.amendments, a.carrier ≠ some w.nextRunId) :
    let w1 := applyOnCycleRun payDateOf w g p payDate emps
    let newRun := w1.runs.head (by dsimp [w1, applyOnCycleRun]; exact List.cons_ne_nil _ _)
    let w2 := applyDeleteUnpaidRun w1 newRun
    w2.runs = w.runs ∧ w2.entries = w.entries ∧ w2.amendments = w.amendments := by
  dsimp only [applyOnCycleRun, applyDeleteUnpaidRun]
  simp only [List.head_cons]
  refine ⟨?_, ?_, ?_⟩
  · simp only [List.filter_cons, bne_self_eq_false, Bool.false_eq_true, ↓reduceIte]
    apply List.filter_eq_self.mpr
    intro r hr
    simp only [bne_iff_ne, ne_eq]
    exact Nat.ne_of_lt (hSafe.runIds_lt r hr)
  · unfold unsealByRun sealEntries
    rw [List.map_map]
    conv => rhs; rw [← List.map_id w.entries]
    apply List.map_congr_left
    intro en hEn
    dsimp only [Function.comp_apply, id_eq]
    cases hCont :
        ((w.entries.filter fun en_1 =>
            en_1.active && emps.contains en_1.emp && en_1.runSeal.isNone &&
            (en_1.period == p ||
              ((w.amendments.filter fun a => a.carrier.isNone && a.emp == en_1.emp).map (·.period)).eraseDups.contains en_1.period)
          ).map (·.id)).contains en.id with
    | true =>
      have hCont' := hCont
      rw [List.contains_iff_mem, List.mem_map] at hCont'
      rcases hCont' with ⟨y, hyF, hyId⟩
      rw [List.mem_filter] at hyF
      have hYEq : y = en := nodup_map_inj hSafe.entryIds_nodup hyF.1 hEn hyId
      subst hYEq
      have hPred := hyF.2
      simp only [Bool.and_eq_true, Option.isNone_iff_eq_none] at hPred
      have hSealNone : y.runSeal = none := hPred.1.2
      cases y; simp at hSealNone ⊢; exact hSealNone.symm
    | false =>
      cases hS : en.runSeal with
      | none => simp [hS]
      | some rid =>
        rcases hSafe.seals_valid en hEn rid hS with ⟨r, hr, hrId, _⟩
        have hNe : rid ≠ w.nextRunId := hrId ▸ Nat.ne_of_lt (hSafe.runIds_lt r hr)
        simp [hS, hNe]
  · exact draft_onCycle_delete_amendments w.amendments _ _ g p w.nextRunId hNoOpenAtP hNoPriorCarrier

/-- Rejecting a pending approval restores the EXACT original entry (including its original `runSeal`!). -/
theorem approval_reject_exact_inverse
    (w : World) (en : Entry) (newP : Period) (newD : Date) (newA : Int)
    (hUnique : ∀ x ∈ w.entries, x.id = en.id → x = en)
    (hNoPriorAp : ∀ ap ∈ w.approvals, ap.entryId ≠ en.id) :
    let w1 := applySubmitApproval w en newP newD newA
    let w2 : World :=
      { w1 with
        entries := mapEntry w1.entries en.id
          (fun x => { x with
            period := en.period
            date := en.date
            amount := en.amount
            runSeal := en.runSeal })
        approvals := w1.approvals.filter fun x => x.entryId != en.id }
    w2 = w := by
  dsimp only [applySubmitApproval]
  cases w with
  | mk nid nnum rs ens ts ams aps recs leavs =>
    dsimp only at hUnique hNoPriorAp ⊢
    congr 1
    · unfold mapEntry
      rw [List.map_map]
      conv => rhs; rw [← List.map_id ens]
      apply List.map_congr_left
      intro x hx
      dsimp only [Function.comp_apply, id_eq]
      by_cases hEq : x.id = en.id
      · have hX := hUnique x hx hEq
        subst hX
        simp
      · simp [hEq]
    · simp only [List.filter_cons, bne_self_eq_false, Bool.false_eq_true, ↓reduceIte]
      apply List.filter_eq_self.mpr
      intro ap hAp
      simp [hNoPriorAp ap hAp]

/-- Submitting a past-leave/claim move through approval and approving it produces the EXACT same
    `entries`, `amendments`, `approvals`, and `runs` as a direct `moveEntryDate` (proves R12!). -/
theorem approval_approve_equiv_directMove
    (w : World) (en : Entry) (newP : Period) (newD : Date)
    (hUnique : ∀ x ∈ w.entries, x.id = en.id → x = en)
    (hNoPriorAp : ∀ ap ∈ w.approvals, ap.entryId ≠ en.id) :
    let wSubmit := applySubmitApproval w en newP newD en.amount
    let wApprove : World :=
      { wSubmit with
        approvals := wSubmit.approvals.filter fun x => x.entryId != en.id
        amendments := ensureAmendments wSubmit en.emp [en.period, newP] }
    let wDirect : World :=
      { w with
        entries := mapEntry w.entries en.id
          (fun x => { x with period := newP, date := newD, runSeal := none })
        amendments := ensureAmendments w en.emp [en.period, newP] }
    wApprove = wDirect := by
  dsimp only [applySubmitApproval]
  cases w with
  | mk nid nnum rs ens ts ams aps recs leavs =>
    dsimp only at hUnique hNoPriorAp ⊢
    have hAms :
        ensureAmendments
          { nextRunId := nid, nextRunNumber := nnum, runs := rs
          , entries := mapEntry ens en.id (fun x => { x with period := newP, date := newD, amount := en.amount, runSeal := none })
          , terms := ts, amendments := ams
          , approvals := { entryId := en.id, emp := en.emp, beforePeriod := en.period, beforeDate := en.date
                         , beforeAmount := en.amount, beforeSeal := en.runSeal
                         , afterPeriod := newP, afterDate := newD, afterAmount := en.amount } :: aps
          , fulfilledRecoveries := recs, leavers := leavs }
          en.emp [en.period, newP] =
        ensureAmendments
          { nextRunId := nid, nextRunNumber := nnum, runs := rs, entries := ens, terms := ts
          , amendments := ams, approvals := aps, fulfilledRecoveries := recs, leavers := leavs }
          en.emp [en.period, newP] := by
      rfl
    have hAps :
        List.filter (fun x => x.entryId != en.id)
          ({ entryId := en.id, emp := en.emp, beforePeriod := en.period, beforeDate := en.date
           , beforeAmount := en.amount, beforeSeal := en.runSeal
           , afterPeriod := newP, afterDate := newD, afterAmount := en.amount } :: aps) = aps := by
      simp only [List.filter_cons, bne_self_eq_false, Bool.false_eq_true, ↓reduceIte]
      apply List.filter_eq_self.mpr
      intro ap hAp
      simp [hNoPriorAp ap hAp]
    have hEns :
        mapEntry ens en.id (fun x => { x with period := newP, date := newD, amount := en.amount, runSeal := none }) =
        mapEntry ens en.id (fun x => { x with period := newP, date := newD, runSeal := none }) := by
      unfold mapEntry
      apply List.map_congr_left
      intro x hx
      by_cases hEq : x.id = en.id
      · have hX := hUnique x hx hEq
        subst hX
        simp
      · simp [hEq]
    rw [hAms, hAps, hEns]

end Hrms
