/-
  Hrms/GlobalConservation.lean
  Master Global Conservation Theorem (`conservation_preserved`) over ALL
  `Reachable` states of the 15-action Norbital HRMS payroll, sealing,
  amendment, off-cycle, approval, contract-terms, and recovery state machine.

  Proves that in EVERY reachable state `w` from `World.empty`, for EVERY
  employee `e` and EVERY paid period `p`, once settled (no open amendment,
  no unpaid run for `e`, no pending approval touching `(e, p)`, no
  unrecovered leaver debt):

    `paidForPeriod w.runs e p (isRecoverySettled w e p) = duePeriod payDateOf w e p`

  Zero `sorry`s. Depends only on Lean 4 core axioms.
-/
import Hrms.Conservation

namespace Hrms

/-! ### 1. Committed-entry projection (`revertApprovals`) and helper lemmas -/

def hasOnCycle (w : World) (e : EmpId) (p : Period) : Prop :=
  ∃ r ∈ w.runs, r.kind = .onCycle ∧ e ∈ r.employees ∧ r.period = p

theorem hasOnCycle_of_paid {w : World} {e : EmpId} {p : Period}
    (h : hasPaidOnCycle w e p) : hasOnCycle w e p := by
  rcases h with ⟨r, hMem, hK, _, hE, hP⟩
  exact ⟨r, hMem, hK, hE, hP⟩

def revertEntry (aps : List PendingApproval) (x : Entry) : Entry :=
  match aps.find? (fun ap => ap.entryId == x.id) with
  | none => x
  | some ap =>
    { x with
      period := ap.beforePeriod
      date := ap.beforeDate
      amount := ap.beforeAmount
      runSeal := ap.beforeSeal }

def revertApprovals (w : World) : World :=
  { w with entries := w.entries.map (revertEntry w.approvals) }

private theorem find?_eq_some_of_nodup {α β : Type} [DecidableEq β]
    (xs : List α) (f : α → β) (a : α) (b : β)
    (hNd : (xs.map f).Nodup) (hMem : a ∈ xs) (hEq : f a = b) :
    xs.find? (fun x => f x == b) = some a := by
  induction xs with
  | nil => cases hMem
  | cons x xs ih =>
    simp only [List.map_cons, List.nodup_cons] at hNd
    simp only [List.find?_cons]
    cases hMem with
    | head => simp [hEq]
    | tail _ hT =>
      have hNe : f x ≠ b := fun hFx => hNd.1 (List.mem_map.mpr ⟨a, hT, hEq.trans hFx.symm⟩)
      have hB : (f x == b) = false := beq_eq_false_iff_ne.mpr hNe
      simp [hB, ih hNd.2 hT]

private theorem find?_filter_ne {α β : Type} [DecidableEq β]
    (xs : List α) (f : α → β) (b₁ b₂ : β) (hNe : b₁ ≠ b₂) :
    (xs.filter fun x => f x != b₁).find? (fun x => f x == b₂) =
      xs.find? (fun x => f x == b₂) := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    simp only [List.filter_cons]
    cases h1 : (f x != b₁) with
    | true =>
      simp only [↓reduceIte, List.find?_cons]
      cases (f x == b₂) with
      | true => rfl
      | false => exact ih
    | false =>
      have hEq1 : f x = b₁ := by simp at h1; exact h1
      have hNe2 : f x ≠ b₂ := hEq1 ▸ hNe
      have hB : (f x == b₂) = false := beq_eq_false_iff_ne.mpr hNe2
      simp only [Bool.false_eq_true, ↓reduceIte, List.find?_cons, hB]
      exact ih

private theorem find?_eq_none_of_forall {α : Type} (xs : List α) (p : α → Bool)
    (h : ∀ x ∈ xs, p x = false) : xs.find? p = none :=
  List.find?_eq_none.mpr (fun x hx => by simp [h x hx])

private theorem contains_eq_false_of_not_mem {α : Type} [BEq α] [LawfulBEq α]
    {xs : List α} {a : α} (h : a ∉ xs) : xs.contains a = false := by
  cases hc : xs.contains a with
  | false => rfl
  | true => exact absurd (List.contains_iff_mem.mp hc) h

private theorem nodup_filter_ap_ids (aps : List PendingApproval) (eid : EntryId)
    (h : (aps.map (·.entryId)).Nodup) :
    ((aps.filter fun x => x.entryId != eid).map (·.entryId)).Nodup := by
  induction aps with
  | nil => simp
  | cons a as ih =>
    simp only [List.map_cons, List.nodup_cons] at h
    simp only [List.filter_cons]
    split
    · simp only [List.map_cons, List.nodup_cons]
      refine ⟨?_, ih h.2⟩
      intro hMem
      rw [List.mem_map] at hMem
      rcases hMem with ⟨y, hy, hEq⟩
      rw [List.mem_filter] at hy
      exact h.1 (List.mem_map.mpr ⟨y, hy.1, hEq⟩)
    · exact ih h.2

private theorem termsIds_nodup_of_deactivate (ts : List ContractTerms) (tid : TermsId)
    (h : (ts.map (·.id)).Nodup) :
    ((ts.map fun x => if x.id == tid then { x with active := false } else x).map (·.id)).Nodup := by
  have hEq : (ts.map fun x => if x.id == tid then { x with active := false } else x).map (·.id) =
      ts.map (·.id) := by
    rw [List.map_map]
    apply List.map_congr_left
    intro x _
    dsimp only [Function.comp_apply]
    split <;> rfl
  rw [hEq]
  exact h

theorem entriesDue_revertApprovals_eq
    (w : World) (e : EmpId) (p : Period)
    (hApEmp : ∀ ap ∈ w.approvals, ∀ en ∈ w.entries, en.id = ap.entryId → en.emp = ap.emp)
    (hApAfter : ∀ ap ∈ w.approvals, ∀ en ∈ w.entries, en.id = ap.entryId → en.period = ap.afterPeriod)
    (hNoPending : ¬ hasPendingApprovalAt w e p) :
    entriesDue (revertApprovals w) e p = entriesDue w e p := by
  unfold entriesDue revertApprovals
  dsimp only
  congr 1
  let offPayoutIds := (w.runs.filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)
  let pred : Entry → Bool := fun en =>
    en.active && en.emp == e && en.period == p &&
    match en.runSeal with
    | some rid => !offPayoutIds.contains rid
    | none => true
  change (List.filter pred (w.entries.map (revertEntry w.approvals))).map (·.amount) =
         (List.filter pred w.entries).map (·.amount)
  have hSub : ∀ (xs : List Entry),
      (∀ en ∈ xs, en ∈ w.entries) →
      (List.filter pred (xs.map (revertEntry w.approvals))).map (·.amount) =
      (List.filter pred xs).map (·.amount) := by
    intro xs hSubMem
    induction xs with
    | nil => rfl
    | cons x xs ih =>
      have hx : x ∈ w.entries := hSubMem x List.mem_cons_self
      have hRest := ih (fun y hy => hSubMem y (List.mem_cons_of_mem _ hy))
      simp only [List.map_cons, List.filter_cons]
      cases hFind : w.approvals.find? (fun ap => ap.entryId == x.id) with
      | none =>
        have hRevX : revertEntry w.approvals x = x := by simp [revertEntry, hFind]
        rw [hRevX]
        cases hPx : pred x with
        | true => simp [hRest]
        | false => simp [hRest]
      | some ap =>
        have hRevX : revertEntry w.approvals x =
            { x with period := ap.beforePeriod, date := ap.beforeDate
                   , amount := ap.beforeAmount, runSeal := ap.beforeSeal } := by
          simp [revertEntry, hFind]
        rw [hRevX]
        have hApMem : ap ∈ w.approvals := List.mem_of_find?_eq_some hFind
        have hFindP := List.find?_some hFind
        have hApId : ap.entryId = x.id := beq_iff_eq.mp hFindP
        have hEmpEq : x.emp = ap.emp := hApEmp ap hApMem x hx hApId.symm
        have hPerEq : x.period = ap.afterPeriod := hApAfter ap hApMem x hx hApId.symm
        have hP1 : pred { x with period := ap.beforePeriod, date := ap.beforeDate
                               , amount := ap.beforeAmount, runSeal := ap.beforeSeal } = false := by
          simp only [pred]
          by_cases hE : x.emp = e
          · have hNeB : ap.beforePeriod ≠ p := fun hB =>
              hNoPending ⟨ap, hApMem, hEmpEq ▸ hE, Or.inl hB⟩
            simp [hNeB]
          · simp [hE]
        have hP2 : pred x = false := by
          simp only [pred]
          by_cases hE : x.emp = e
          · have hNeA : ap.afterPeriod ≠ p := fun hA =>
              hNoPending ⟨ap, hApMem, hEmpEq ▸ hE, Or.inr hA⟩
            have hNeX : x.period ≠ p := hPerEq ▸ hNeA
            simp [hNeX]
          · simp [hE]
        simp only [hP1, hP2, Bool.false_eq_true, ↓reduceIte]
        exact hRest
  exact hSub w.entries (fun _ h => h)

private theorem revertApprovals_entries_of_submit
    (w : World) (en : Entry) (newP : Period) (newD : Date) (newA : Int)
    (hUnique : ∀ x ∈ w.entries, x.id = en.id → x = en)
    (hNoPending : ∀ ap ∈ w.approvals, ap.entryId ≠ en.id) :
    (revertApprovals (applySubmitApproval w en newP newD newA)).entries =
      (revertApprovals w).entries := by
  unfold revertApprovals applySubmitApproval mapEntry
  dsimp only
  rw [List.map_map]
  apply List.map_congr_left
  intro x hx
  dsimp only [Function.comp_apply]
  unfold revertEntry
  cases hX : (x.id == en.id) with
  | true =>
    have hId : x.id = en.id := beq_iff_eq.mp hX
    have hXEq := hUnique x hx hId
    subst hXEq
    simp only [↓reduceIte, List.find?_cons]
    have hNone : w.approvals.find? (fun ap => ap.entryId == x.id) = none :=
      find?_eq_none_of_forall _ _ (fun ap hAp => by simp [hNoPending ap hAp])
    simp [hNone]
  | false =>
    have hNe : en.id ≠ x.id := fun hEq => by simp [hEq] at hX
    have hB : (en.id == x.id) = false := beq_eq_false_iff_ne.mpr hNe
    simp [hB]

private theorem revertApprovals_entries_of_reject
    (w : World) (eid : EntryId) (ap : PendingApproval)
    (hApMem : ap ∈ w.approvals) (hApId : ap.entryId = eid)
    (hApNd : (w.approvals.map (·.entryId)).Nodup) :
    (revertApprovals
      { w with
        entries := mapEntry w.entries eid
          (fun x => { x with
            period := ap.beforePeriod
            date := ap.beforeDate
            amount := ap.beforeAmount
            runSeal := ap.beforeSeal })
        approvals := w.approvals.filter fun x => x.entryId != eid }).entries =
      (revertApprovals w).entries := by
  unfold revertApprovals mapEntry
  dsimp only
  rw [List.map_map]
  apply List.map_congr_left
  intro x _
  dsimp only [Function.comp_apply]
  unfold revertEntry
  cases hX : (x.id == eid) with
  | true =>
    have hId : x.id = eid := beq_iff_eq.mp hX
    simp only [↓reduceIte]
    have hNone : (w.approvals.filter fun a => a.entryId != eid).find? (fun a => a.entryId == x.id) = none := by
      apply find?_eq_none_of_forall
      intro a ha
      rw [List.mem_filter] at ha
      have hNe : a.entryId ≠ eid := by simpa using ha.2
      simp [hId, hNe]
    have hSome : w.approvals.find? (fun a => a.entryId == x.id) = some ap :=
      find?_eq_some_of_nodup w.approvals (·.entryId) ap x.id hApNd hApMem (hApId.trans hId.symm)
    simp [hNone, hSome]
  | false =>
    have hNe : eid ≠ x.id := fun hEq => by simp [hEq] at hX
    simp only [Bool.false_eq_true, ↓reduceIte]
    rw [find?_filter_ne w.approvals (·.entryId) eid x.id hNe]

private theorem entriesDue_cons_other
    (w : World) (en : Entry) (e : EmpId) (p : Period)
    (hDiff : en.emp ≠ e ∨ en.period ≠ p) :
    entriesDue { w with entries := en :: w.entries } e p = entriesDue w e p := by
  rcases hDiff with hE | hP
  · simp [entriesDue, hE]
  · simp [entriesDue, hP]

private theorem entriesDue_map_entry_irrelevant
    (runs : List Run) (entries : List Entry) (f g : Entry → Entry) (e : EmpId) (p : Period)
    (hSame : ∀ x ∈ entries,
      (((f x).emp = e ∧ (f x).period = p) ∨ ((g x).emp = e ∧ (g x).period = p)) → f x = g x) :
    let offPayoutIds := (runs.filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)
    let pred : Entry → Bool := fun en =>
      en.active && en.emp == e && en.period == p &&
      match en.runSeal with
      | some rid => !offPayoutIds.contains rid
      | none => true
    sumInts ((List.filter pred (entries.map f)).map (·.amount)) =
      sumInts ((List.filter pred (entries.map g)).map (·.amount)) := by
  dsimp only
  congr 1
  induction entries with
  | nil => rfl
  | cons x xs ih =>
    have hx := hSame x List.mem_cons_self
    have hRest := ih (fun y hy => hSame y (List.mem_cons_of_mem _ hy))
    simp only [List.map_cons, List.filter_cons]
    by_cases hHit : ((f x).emp = e ∧ (f x).period = p) ∨ ((g x).emp = e ∧ (g x).period = p)
    · rw [hx hHit]
      cases hB : ((g x).active && (g x).emp == e && (g x).period == p &&
        match (g x).runSeal with
        | some rid => !((runs.filter fun (r : Run) => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)).contains rid
        | none => true) with
      | true => simp only [↓reduceIte, List.map_cons]; rw [hRest]
      | false => simp only [Bool.false_eq_true, ↓reduceIte]; exact hRest
    · have h1 :
          ((f x).active && (f x).emp == e && (f x).period == p &&
            match (f x).runSeal with
            | some rid => !((runs.filter fun (r : Run) => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)).contains rid
            | none => true) = false := by
        by_cases hE : (f x).emp = e
        · have hNeP : (f x).period ≠ p := fun hPer => hHit (Or.inl ⟨hE, hPer⟩)
          simp [hNeP]
        · simp [hE]
      have h2 :
          ((g x).active && (g x).emp == e && (g x).period == p &&
            match (g x).runSeal with
            | some rid => !((runs.filter fun (r : Run) => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)).contains rid
            | none => true) = false := by
        by_cases hE : (g x).emp = e
        · have hNeP : (g x).period ≠ p := fun hPer => hHit (Or.inr ⟨hE, hPer⟩)
          simp [hNeP]
        · simp [hE]
      simp only [h1, h2, Bool.false_eq_true, ↓reduceIte]
      exact hRest

private theorem entriesDue_seal_change_irrelevant
    (runs₁ runs₂ : List Run) (entries : List Entry)
    (f g : Entry → Entry) (e : EmpId) (p : Period)
    (hSameField : ∀ x ∈ entries,
      (f x).active = (g x).active ∧ (f x).emp = (g x).emp ∧
      (f x).period = (g x).period ∧ (f x).amount = (g x).amount)
    (hSameOff : ∀ x ∈ entries, (g x).active = true → (g x).emp = e → (g x).period = p →
      (match (f x).runSeal with
       | some rid => !((runs₁.filter fun (r : Run) => r.kind == RunKind.offCycle && r.carriedAmendments.isEmpty).map (fun (r : Run) => r.id)).contains rid
       | none => true) =
      (match (g x).runSeal with
       | some rid => !((runs₂.filter fun (r : Run) => r.kind == RunKind.offCycle && r.carriedAmendments.isEmpty).map (fun (r : Run) => r.id)).contains rid
       | none => true)) :
    sumInts (((entries.map f).filter fun en =>
      en.active && en.emp == e && en.period == p &&
      match en.runSeal with
      | some rid => !((runs₁.filter fun (r : Run) => r.kind == RunKind.offCycle && r.carriedAmendments.isEmpty).map (fun (r : Run) => r.id)).contains rid
      | none => true).map (·.amount)) =
    sumInts (((entries.map g).filter fun en =>
      en.active && en.emp == e && en.period == p &&
      match en.runSeal with
      | some rid => !((runs₂.filter fun (r : Run) => r.kind == RunKind.offCycle && r.carriedAmendments.isEmpty).map (fun (r : Run) => r.id)).contains rid
      | none => true).map (·.amount)) := by
  congr 1
  induction entries with
  | nil => rfl
  | cons x xs ih =>
    have hF := hSameField x List.mem_cons_self
    have hRest := ih
      (fun y hy => hSameField y (List.mem_cons_of_mem _ hy))
      (fun y hy => hSameOff y (List.mem_cons_of_mem _ hy))
    simp only [List.map_cons, List.filter_cons]
    by_cases hHit : (g x).active = true ∧ (g x).emp = e ∧ (g x).period = p
    · rcases hHit with ⟨hAct, hEmp, hPer⟩
      have hOff := hSameOff x List.mem_cons_self hAct hEmp hPer
      simp only [hF.1, hF.2.1, hF.2.2.1, hAct, hEmp, hPer, beq_self_eq_true, Bool.true_and]
      rw [hOff]
      cases hM : (match (g x).runSeal with
        | some rid => !((runs₂.filter fun (r : Run) => r.kind == RunKind.offCycle && r.carriedAmendments.isEmpty).map (fun (r : Run) => r.id)).contains rid
        | none => true) with
      | true => simp only [↓reduceIte, List.map_cons, hF.2.2.2]; rw [hRest]
      | false => simp only [Bool.false_eq_true, ↓reduceIte]; exact hRest
    · have hFalseG : ((g x).active && ((g x).emp == e) && ((g x).period == p)) = false := by
        cases hA : (g x).active with
        | false => simp
        | true =>
          cases hE : ((g x).emp == e) with
          | false => simp
          | true =>
            cases hP : ((g x).period == p) with
            | false => simp
            | true =>
              exfalso
              exact hHit ⟨hA, beq_iff_eq.mp hE, beq_iff_eq.mp hP⟩
      have hFalseF : ((f x).active && ((f x).emp == e) && ((f x).period == p)) = false := by
        rw [hF.1, hF.2.1, hF.2.2.1]; exact hFalseG
      simp only [hFalseF, hFalseG, Bool.false_and, Bool.false_eq_true, ↓reduceIte]
      exact hRest

private theorem termsRateAsOf_cons_irrelevant
    (terms : List ContractTerms) (t : ContractTerms) (e : EmpId) (p : Period) (asOf : Date)
    (hIrr : t.emp ≠ e ∨ ¬ (t.effectiveFrom ≤ p)) :
    termsRateAsOf (t :: terms) e p asOf = termsRateAsOf terms e p asOf := by
  unfold termsRateAsOf
  simp only [List.filter_cons]
  have hF : (t.active && t.emp == e && decide (t.effectiveFrom ≤ p) && decide (t.signedOn ≤ asOf)) = false := by
    rcases hIrr with hE | hEff
    · simp [hE]
    · simp [hEff]
  rw [hF]
  rfl

private theorem termsRateAsOf_deactivate_irrelevant
    (terms : List ContractTerms) (tid : TermsId) (e : EmpId) (p : Period) (asOf : Date)
    (hIrr : ∀ x ∈ terms, x.id = tid → x.emp ≠ e ∨ ¬ (x.effectiveFrom ≤ p)) :
    termsRateAsOf (terms.map fun x => if x.id == tid then { x with active := false } else x) e p asOf =
      termsRateAsOf terms e p asOf := by
  unfold termsRateAsOf
  have hFilt :
      List.filter (fun t => t.active && t.emp == e && decide (t.effectiveFrom ≤ p) && decide (t.signedOn ≤ asOf))
        (terms.map fun x => if x.id == tid then { x with active := false } else x) =
      List.filter (fun t => t.active && t.emp == e && decide (t.effectiveFrom ≤ p) && decide (t.signedOn ≤ asOf))
        terms := by
    induction terms with
    | nil => rfl
    | cons x xs ih =>
      have hRest := ih (fun y hy => hIrr y (List.mem_cons_of_mem _ hy))
      simp only [List.map_cons, List.filter_cons]
      cases hEq : (x.id == tid) with
      | true =>
        simp only [↓reduceIte, Bool.false_and]
        have hXId : x.id = tid := beq_iff_eq.mp hEq
        have hF : (x.active && x.emp == e && decide (x.effectiveFrom ≤ p) && decide (x.signedOn ≤ asOf)) = false := by
          rcases hIrr x List.mem_cons_self hXId with hE | hEff
          · simp [hE]
          · simp [hEff]
        simp only [hF, Bool.false_eq_true, ↓reduceIte]
        exact hRest
      | false =>
        simp only [Bool.false_eq_true, ↓reduceIte]
        cases hP : (x.active && x.emp == e && decide (x.effectiveFrom ≤ p) && decide (x.signedOn ≤ asOf)) with
        | true => simp only [↓reduceIte]; rw [hRest]
        | false => simp only [Bool.false_eq_true, ↓reduceIte]; exact hRest
  rw [hFilt]

private theorem ensureAmendment_preserves_source_valid
    (w : World) (e : EmpId) (p : Period)
    (hSrc : ∀ a ∈ w.amendments,
      ∃ r ∈ w.runs, r.kind = .onCycle ∧ a.emp ∈ r.employees ∧ r.period = a.period ∧ r.group = a.group ∧
        (r.state = .paid ∨ (a.carrier = none ∧ a.emp ∈ r.deferredFor))) :
    ∀ a ∈ ensureAmendment w e p,
      ∃ r ∈ w.runs, r.kind = .onCycle ∧ a.emp ∈ r.employees ∧ r.period = a.period ∧ r.group = a.group ∧
        (r.state = .paid ∨ (a.carrier = none ∧ a.emp ∈ r.deferredFor)) := by
  unfold ensureAmendment
  cases hGrp : paidOnCycleGroup w e p with
  | none => exact hSrc
  | some g =>
    dsimp only
    split
    · exact hSrc
    · intro a ha
      cases ha with
      | head =>
        unfold paidOnCycleGroup at hGrp
        cases hFind : w.runs.find? (fun r => r.kind == .onCycle && r.state == .paid && r.employees.contains e && r.period == p) with
        | none => rw [hFind] at hGrp; simp at hGrp
        | some r =>
          have hRMem := List.mem_of_find?_eq_some hFind
          have hRPred := List.find?_some hFind
          simp only [Bool.and_eq_true, beq_iff_eq, List.contains_iff_mem] at hRPred
          have hGrpEq : r.group = g := by rw [hFind] at hGrp; injection hGrp
          exact ⟨r, hRMem, hRPred.1.1.1, hRPred.1.2, hRPred.2, hGrpEq, Or.inl hRPred.1.1.2⟩
      | tail _ hT => exact hSrc a hT

private theorem ensureAmendments_preserves_source_valid
    (w : World) (e : EmpId) (ps : List Period)
    (hSrc : ∀ a ∈ w.amendments,
      ∃ r ∈ w.runs, r.kind = .onCycle ∧ a.emp ∈ r.employees ∧ r.period = a.period ∧ r.group = a.group ∧
        (r.state = .paid ∨ (a.carrier = none ∧ a.emp ∈ r.deferredFor))) :
    ∀ a ∈ ensureAmendments w e ps,
      ∃ r ∈ w.runs, r.kind = .onCycle ∧ a.emp ∈ r.employees ∧ r.period = a.period ∧ r.group = a.group ∧
        (r.state = .paid ∨ (a.carrier = none ∧ a.emp ∈ r.deferredFor)) := by
  unfold ensureAmendments
  induction ps generalizing w with
  | nil => exact hSrc
  | cons q qs ih =>
    simp only [List.foldl_cons]
    exact ih { w with amendments := ensureAmendment w e q }
      (ensureAmendment_preserves_source_valid w e q hSrc)

private theorem ensureAmendment_preserves_mem
    (w : World) (e : EmpId) (p : Period) (a : Amendment) (h : a ∈ w.amendments) :
    a ∈ ensureAmendment w e p := by
  unfold ensureAmendment
  cases paidOnCycleGroup w e p with
  | none => exact h
  | some _ =>
    dsimp only
    split
    · exact h
    · exact List.mem_cons_of_mem _ h

private theorem ensureAmendments_preserves_mem
    (w : World) (e : EmpId) (ps : List Period) (a : Amendment) (h : a ∈ w.amendments) :
    a ∈ ensureAmendments w e ps := by
  unfold ensureAmendments
  induction ps generalizing w with
  | nil => exact h
  | cons q qs ih =>
    simp only [List.foldl_cons]
    exact ih { w with amendments := ensureAmendment w e q } (ensureAmendment_preserves_mem w e q a h)

private theorem paidOnCycle_of_onCycle_not_held
    (w : World) (e : EmpId) (p : Period) (rSeal : Option RunId)
    (hOn : hasOnCycle w e p) (hNotHeld : ¬ isHeldByUnpaid w e p rSeal) :
    hasPaidOnCycle w e p := by
  rcases hOn with ⟨r, hMem, hK, hE, hP⟩
  cases hSt : r.state with
  | paid => exact ⟨r, hMem, hK, hSt, hE, hP⟩
  | unpaid => exact absurd ⟨r, hMem, hSt, hE, Or.inr (Or.inr (hP ▸ Nat.le_refl p))⟩ hNotHeld

private theorem paidForPeriod_filter_zero
    (runs : List Run) (pred : Run → Bool) (e : EmpId) (p : Period) (s : Bool)
    (hDropZero : ∀ r ∈ runs, pred r = false → runLinesFor r e p s = 0) :
    paidForPeriod (runs.filter pred) e p s = paidForPeriod runs e p s := by
  unfold paidForPeriod
  induction runs with
  | nil => rfl
  | cons r rs ih =>
    simp only [List.filter_cons, List.map_cons, sumInts]
    cases hP : pred r with
    | true =>
      simp only [↓reduceIte, List.map_cons, sumInts]
      rw [ih (fun x hx => hDropZero x (List.mem_cons_of_mem _ hx))]
    | false =>
      simp only [Bool.false_eq_true, ↓reduceIte]
      have hZero := hDropZero r List.mem_cons_self hP
      rw [hZero, Int.zero_add]
      exact ih (fun x hx => hDropZero x (List.mem_cons_of_mem _ hx))

private theorem paidForPeriod_pay_eq
    (runs : List Run) (rid : RunId) (e : EmpId) (p : Period) (s : Bool) :
    paidForPeriod (runs.map fun x => if x.id == rid then { x with state := .paid } else x) e p s =
      paidForPeriod runs e p s := by
  unfold paidForPeriod
  rw [List.map_map]
  congr 1
  apply List.map_congr_left
  intro r _
  dsimp only [Function.comp_apply]
  split <;> rfl

private theorem revertEntry_seal_preserves_fields (aps : List PendingApproval) (x : Entry) (s : Option RunId) :
    (revertEntry aps { x with runSeal := s }).active = (revertEntry aps x).active ∧
    (revertEntry aps { x with runSeal := s }).emp = (revertEntry aps x).emp ∧
    (revertEntry aps { x with runSeal := s }).period = (revertEntry aps x).period ∧
    (revertEntry aps { x with runSeal := s }).amount = (revertEntry aps x).amount := by
  unfold revertEntry
  cases aps.find? (fun ap => ap.entryId == x.id) <;> simp

/-! ### 2. Full inductive invariant over ALL `Reachable` worlds -/

structure ConservationInv (payDateOf : Period → Date) (w : World) : Prop where
  safe : SafeWithApprovals w
  ap_ids_nodup : (w.approvals.map (·.entryId)).Nodup
  terms_ids_nodup : (w.terms.map (·.id)).Nodup
  ap_after_match : ∀ ap ∈ w.approvals, ∀ en ∈ w.entries, en.id = ap.entryId → en.period = ap.afterPeriod
  ap_before_unsealed_open : ∀ ap ∈ w.approvals, ap.beforeSeal = none →
    hasOnCycle w ap.emp ap.beforePeriod → hasOpenAmendment w ap.emp ap.beforePeriod
  onCycle_unique : ∀ r₁ ∈ w.runs, ∀ r₂ ∈ w.runs,
    r₁.kind = .onCycle → r₂.kind = .onCycle →
    ∀ e, e ∈ r₁.employees → e ∈ r₂.employees → r₁.period = r₂.period → r₁.id = r₂.id
  run_lines_scope : ∀ r ∈ w.runs, ∀ e p s,
    ¬ (r.kind = .onCycle ∧ e ∈ r.employees ∧ r.period = p) →
    (∀ t ∈ r.carriedAmendments, ¬ (t.1 = e ∧ t.2.2 = p)) →
    runLinesFor r e p s = 0
  amendments_source_valid : ∀ a ∈ w.amendments,
    ∃ r ∈ w.runs, r.kind = .onCycle ∧ a.emp ∈ r.employees ∧ r.period = a.period ∧ r.group = a.group ∧
      (r.state = .paid ∨ (a.carrier = none ∧ a.emp ∈ r.deferredFor))
  carried_is_paid_onCycle : ∀ r ∈ w.runs, ∀ t ∈ r.carriedAmendments,
    ∃ r₀ ∈ w.runs, r₀.kind = .onCycle ∧ r₀.state = .paid ∧ t.1 ∈ r₀.employees ∧ r₀.period = t.2.2 ∧ r₀.group = t.2.1
  unpaid_carried_has_am : ∀ r ∈ w.runs, r.state = .unpaid →
    ∀ t ∈ r.carriedAmendments, ∃ a ∈ w.amendments, a.carrier = some r.id ∧ a.emp = t.1 ∧ a.group = t.2.1 ∧ a.period = t.2.2
  deferredFor_subset_onCycle : ∀ r ∈ w.runs, ∀ e ∈ r.deferredFor, r.kind = .onCycle ∧ e ∈ r.employees
  obligations_valid : ∀ r ∈ w.runs, ∀ e p, (e, p) ∈ r.recoveryObligations →
    r.kind = .onCycle ∧ e ∈ r.employees ∧ r.period = p
  fulfilled_is_paid : ∀ e p, (e, p) ∈ w.fulfilledRecoveries → hasPaidOnCycle w e p
  unsealed_implies_open : ∀ en ∈ w.entries, en.active = true → en.runSeal = none →
    hasOnCycle w en.emp en.period →
    hasOpenAmendment w en.emp en.period ∨ ∃ ap ∈ w.approvals, ap.entryId = en.id
  unpaid_seal_scope : ∀ r ∈ w.runs, r.state = .unpaid → ∀ en ∈ w.entries, en.runSeal = some r.id →
    (r.kind = .onCycle ∧ en.emp ∈ r.employees ∧ en.period = r.period) ∨
    (r.kind = .offCycle ∧ r.carriedAmendments = []) ∨
    (∃ t ∈ r.carriedAmendments, t.1 = en.emp ∧ t.2.2 = en.period)
  unpaid_offPayout_seals_open : ∀ r ∈ w.runs,
    r.state = .unpaid → r.kind = .offCycle → r.carriedAmendments = [] →
    ∀ en ∈ w.entries, en.active = true → en.runSeal = some r.id →
    hasOnCycle w en.emp en.period → hasOpenAmendment w en.emp en.period
  conserves : ∀ e p,
    hasOnCycle w e p →
    ¬ hasOpenAmendment w e p →
    ¬ hasUnrecoveredDebt w e p →
    paidForPeriod w.runs e p (isRecoverySettled w e p) =
      duePeriod payDateOf (revertApprovals w) e p
  debt_settles_exact : ∀ r ∈ w.runs, ∀ e p,
    (e, p) ∈ r.recoveryObligations →
    (∀ r' ∈ w.runs, ∀ t ∈ r'.carriedAmendments, ¬ (t.1 = e ∧ t.2.2 = p)) →
    ¬ hasOpenAmendment w e p →
    paidForPeriod w.runs e p true = duePeriod payDateOf (revertApprovals w) e p

private theorem ConservationInv.openAm_unique_group {payDateOf : Period → Date} {w : World}
    (hInv : ConservationInv payDateOf w)
    (a₁ : Amendment) (h₁ : a₁ ∈ w.amendments) (a₂ : Amendment) (h₂ : a₂ ∈ w.amendments)
    (hE : a₁.emp = a₂.emp) (hP : a₁.period = a₂.period) : a₁.group = a₂.group := by
  rcases hInv.amendments_source_valid a₁ h₁ with ⟨r₁, hr₁, hK₁, hE₁, hP₁, hG₁, _⟩
  rcases hInv.amendments_source_valid a₂ h₂ with ⟨r₂, hr₂, hK₂, hE₂, hP₂, hG₂, _⟩
  have hId := hInv.onCycle_unique r₁ hr₁ r₂ hr₂ hK₁ hK₂ a₁.emp hE₁ (hE ▸ hE₂) (hP₁.trans (hP.trans hP₂.symm))
  have hREq : r₁ = r₂ := nodup_map_inj hInv.safe.1.runIds_nodup hr₁ hr₂ hId
  rw [← hG₁, hREq, hG₂]

private theorem ConservationInv.no_lines_without_onCycle {payDateOf : Period → Date} {w : World}
    (hInv : ConservationInv payDateOf w) (e : EmpId) (p : Period) (hNoOn : ¬ hasOnCycle w e p)
    (r : Run) (hr : r ∈ w.runs) (s : Bool) : runLinesFor r e p s = 0 := by
  apply hInv.run_lines_scope r hr e p s
  · intro ⟨hK, hE, hP⟩; exact hNoOn ⟨r, hr, hK, hE, hP⟩
  · intro t ht ⟨hTE, hTP⟩
    rcases hInv.carried_is_paid_onCycle r hr t ht with ⟨r₀, hr₀, hK₀, _, hE₀, hP₀, _⟩
    exact hNoOn ⟨r₀, hr₀, hK₀, hTE ▸ hE₀, hP₀.trans hTP⟩

theorem conservationInv_empty (payDateOf : Period → Date) :
    ConservationInv payDateOf World.empty := by
  refine
    { safe := safeWithApprovals_empty
    , ap_ids_nodup := by simp [World.empty]
    , terms_ids_nodup := by simp [World.empty]
    , ap_after_match := by simp [World.empty]
    , ap_before_unsealed_open := by simp [World.empty]
    , onCycle_unique := by simp [World.empty]
    , run_lines_scope := by simp [World.empty]
    , amendments_source_valid := by simp [World.empty]
    , carried_is_paid_onCycle := by simp [World.empty]
    , unpaid_carried_has_am := by simp [World.empty]
    , deferredFor_subset_onCycle := by simp [World.empty]
    , obligations_valid := by simp [World.empty]
    , fulfilled_is_paid := by simp [World.empty]
    , unsealed_implies_open := by intro _ h; simp [World.empty] at h
    , unpaid_seal_scope := by intro _ h; simp [World.empty] at h
    , unpaid_offPayout_seals_open := by intro _ h; simp [World.empty] at h
    , conserves := by intro _ _ ⟨r, hr, _⟩; simp [World.empty] at hr
    , debt_settles_exact := by intro _ hr; simp [World.empty] at hr }

/-- Master Step Preservation Theorem: EVERY ONE of the 15 transitions preserves `ConservationInv`! -/
theorem conservationInv_step
    {payDateOf : Period → Date} {w w' : World} {act : Action}
    (hInv : ConservationInv payDateOf w) (hStep : Step payDateOf w act w') :
    ConservationInv payDateOf w' := by
  have hSafe' := safeWithApprovals_step hInv.safe hStep
  have hSafe := hInv.safe.1
  have hApSeals := hInv.safe.2.1
  have hApNotUnp := hInv.safe.2.2.1
  have hApEmp := hInv.safe.2.2.2.1
  have hApExists := hInv.safe.2.2.2.2
  cases hStep with
  | @createEntry en hFresh hActive hUnsealed hNotHeld hNoPending =>
    have hRevHead : revertEntry w.approvals en = en := by
      unfold revertEntry
      have hNone : w.approvals.find? (fun ap => ap.entryId == en.id) = none := by
        apply find?_eq_none_of_forall
        intro ap hAp
        rcases hApExists ap hAp with ⟨y, hy, hyId⟩
        have hNe : ap.entryId ≠ en.id := fun hEq => hFresh y hy (hyId.trans hEq)
        simp [hNe]
      simp [hNone]
    have hDueOther : ∀ e p, (en.emp ≠ e ∨ en.period ≠ p) →
        duePeriod payDateOf (revertApprovals { w with entries := en :: w.entries, amendments := ensureAmendment w en.emp en.period }) e p =
        duePeriod payDateOf (revertApprovals w) e p := by
      intro e p hDiff
      unfold duePeriod; congr 1
      unfold revertApprovals; dsimp only; rw [List.map_cons, hRevHead]
      exact entriesDue_cons_other (revertApprovals w) en e p hDiff
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := ?_
      , ap_before_unsealed_open := fun ap hAp hS hOn =>
          ensureAmendment_preserves_open w en.emp ap.emp en.period ap.beforePeriod
            (hInv.ap_before_unsealed_open ap hAp hS hOn)
      , onCycle_unique := hInv.onCycle_unique
      , run_lines_scope := hInv.run_lines_scope
      , amendments_source_valid := ensureAmendment_preserves_source_valid w en.emp en.period hInv.amendments_source_valid
      , carried_is_paid_onCycle := hInv.carried_is_paid_onCycle
      , unpaid_carried_has_am := fun r hr hUnp t ht =>
          let ⟨a, ha, hRest⟩ := hInv.unpaid_carried_has_am r hr hUnp t ht
          ⟨a, ensureAmendment_preserves_mem w en.emp en.period a ha, hRest⟩
      , deferredFor_subset_onCycle := hInv.deferredFor_subset_onCycle
      , obligations_valid := hInv.obligations_valid
      , fulfilled_is_paid := hInv.fulfilled_is_paid
      , unsealed_implies_open := ?_
      , unpaid_seal_scope := fun r hr hUnp x hx hS => by
          cases hx with
          | head => rw [hUnsealed] at hS; contradiction
          | tail _ hT => exact hInv.unpaid_seal_scope r hr hUnp x hT hS
      , unpaid_offPayout_seals_open := ?_
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · intro ap hAp x hx hId
      cases hx with
      | head =>
        rcases hApExists ap hAp with ⟨y, hy, hyId⟩
        exact absurd (hyId.trans hId.symm) (hFresh y hy)
      | tail _ hT => exact hInv.ap_after_match ap hAp x hT hId
    · intro x hx hAct hSeal hOn
      cases hx with
      | head =>
        exact Or.inl (ensureAmendment_covers w en.emp en.period
          (paidOnCycle_of_onCycle_not_held w en.emp en.period none hOn hNotHeld))
      | tail _ hT =>
        rcases hInv.unsealed_implies_open x hT hAct hSeal hOn with hO | hP
        · exact Or.inl (ensureAmendment_preserves_open w en.emp x.emp en.period x.period hO)
        · exact Or.inr hP
    · intro r hr hUnp hK hCar x hx hAct hSeal hOn
      cases hx with
      | head => rw [hUnsealed] at hSeal; contradiction
      | tail _ hT =>
        exact ensureAmendment_preserves_open w en.emp x.emp en.period x.period
          (hInv.unpaid_offPayout_seals_open r hr hUnp hK hCar x hT hAct hSeal hOn)
    · intro e p hOn hNoOpen hNoDebt
      have hNoOpenW : ¬ hasOpenAmendment w e p := fun hO =>
        hNoOpen (ensureAmendment_preserves_open w en.emp e en.period p hO)
      have hDiff : en.emp ≠ e ∨ en.period ≠ p := by
        by_cases hE : en.emp = e
        · by_cases hP : en.period = p
          · exfalso; subst hE; subst hP
            exact hNoOpen (ensureAmendment_covers w en.emp en.period
              (paidOnCycle_of_onCycle_not_held w en.emp en.period none hOn hNotHeld))
          · exact Or.inr hP
        · exact Or.inl hE
      rw [hDueOther e p hDiff]
      exact hInv.conserves e p hOn hNoOpenW hNoDebt
    · intro r hr e p hObl hNoCar hNoOpen
      have hNoOpenW : ¬ hasOpenAmendment w e p := fun hO =>
        hNoOpen (ensureAmendment_preserves_open w en.emp e en.period p hO)
      have hOn : hasOnCycle w e p := by
        rcases hInv.obligations_valid r hr e p hObl with ⟨hK, hE, hP⟩
        exact ⟨r, hr, hK, hE, hP⟩
      have hDiff : en.emp ≠ e ∨ en.period ≠ p := by
        by_cases hE : en.emp = e
        · by_cases hP : en.period = p
          · exfalso; subst hE; subst hP
            exact hNoOpen (ensureAmendment_covers w en.emp en.period
              (paidOnCycle_of_onCycle_not_held w en.emp en.period none hOn hNotHeld))
          · exact Or.inr hP
        · exact Or.inl hE
      rw [hDueOther e p hDiff]
      exact hInv.debt_settles_exact r hr e p hObl hNoCar hNoOpenW

  | @editEntry eid en newAmt hMem hId hActive hNotHeld _ hNoPend =>
    have hMapRev : ∀ (e : EmpId) (p : Period), (en.emp ≠ e ∨ en.period ≠ p) →
        duePeriod payDateOf (revertApprovals { w with entries := mapEntry w.entries eid (fun x => { x with amount := newAmt }), amendments := ensureAmendment w en.emp en.period }) e p =
        duePeriod payDateOf (revertApprovals w) e p := by
      intro e p hDiff
      unfold duePeriod entriesDue revertApprovals mapEntry; dsimp only; congr 1
      rw [List.map_map]
      apply entriesDue_map_entry_irrelevant w.runs w.entries _ _ e p
      intro x hx hHit
      cases hX : (x.id == eid) with
      | true =>
        have hXEq : x = en := nodup_map_inj hSafe.entryIds_nodup hx hMem ((beq_iff_eq.mp hX).trans hId.symm)
        subst hXEq
        have hNone : w.approvals.find? (fun ap => ap.entryId == x.id) = none :=
          find?_eq_none_of_forall _ _ (fun ap hAp => by simp [hId, hNoPend ap hAp])
        exfalso
        simp only [Function.comp_apply, hX, ↓reduceIte, revertEntry, hNone] at hHit
        rcases hHit with ⟨hE, hP⟩ | ⟨hE, hP⟩ <;> rcases hDiff with hNE | hNP
        · exact hNE hE
        · exact hNP hP
        · exact hNE hE
        · exact hNP hP
      | false => simp only [Function.comp_apply, hX, Bool.false_eq_true, ↓reduceIte]
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := ?_
      , ap_before_unsealed_open := fun ap hAp hS hOn =>
          ensureAmendment_preserves_open w en.emp ap.emp en.period ap.beforePeriod
            (hInv.ap_before_unsealed_open ap hAp hS hOn)
      , onCycle_unique := hInv.onCycle_unique
      , run_lines_scope := hInv.run_lines_scope
      , amendments_source_valid := ensureAmendment_preserves_source_valid w en.emp en.period hInv.amendments_source_valid
      , carried_is_paid_onCycle := hInv.carried_is_paid_onCycle
      , unpaid_carried_has_am := fun r hr hUnp t ht =>
          let ⟨a, ha, hRest⟩ := hInv.unpaid_carried_has_am r hr hUnp t ht
          ⟨a, ensureAmendment_preserves_mem w en.emp en.period a ha, hRest⟩
      , deferredFor_subset_onCycle := hInv.deferredFor_subset_onCycle
      , obligations_valid := hInv.obligations_valid
      , fulfilled_is_paid := hInv.fulfilled_is_paid
      , unsealed_implies_open := ?_
      , unpaid_seal_scope := ?_
      , unpaid_offPayout_seals_open := ?_
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · intro ap hAp x hx hXId
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) <;>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hXId ⊢ <;>
        exact hInv.ap_after_match ap hAp y hy hXId
    · intro x hx hAct hSeal hOn
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) <;>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
      · rcases hInv.unsealed_implies_open y hy hAct hSeal hOn with hO | hP
        · exact Or.inl (ensureAmendment_preserves_open w en.emp y.emp en.period y.period hO)
        · exact Or.inr hP
      · rcases hInv.unsealed_implies_open y hy hAct hSeal hOn with hO | hP
        · exact Or.inl (ensureAmendment_preserves_open w en.emp y.emp en.period y.period hO)
        · exact Or.inr hP
    · intro r hr hUnp x hx hS
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) <;>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hS ⊢ <;>
        exact hInv.unpaid_seal_scope r hr hUnp y hy hS
    · intro r hr hUnp hK hCar x hx hAct hSeal hOn
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) <;>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢ <;>
        exact ensureAmendment_preserves_open w en.emp y.emp en.period y.period
          (hInv.unpaid_offPayout_seals_open r hr hUnp hK hCar y hy hAct hSeal hOn)
    · intro e p hOn hNoOpen hNoDebt
      have hNoOpenW : ¬ hasOpenAmendment w e p := fun hO =>
        hNoOpen (ensureAmendment_preserves_open w en.emp e en.period p hO)
      have hDiff : en.emp ≠ e ∨ en.period ≠ p := by
        by_cases hE : en.emp = e
        · by_cases hP : en.period = p
          · exfalso; subst hE; subst hP
            exact hNoOpen (ensureAmendment_covers w en.emp en.period
              (paidOnCycle_of_onCycle_not_held w en.emp en.period en.runSeal hOn hNotHeld))
          · exact Or.inr hP
        · exact Or.inl hE
      rw [hMapRev e p hDiff]
      exact hInv.conserves e p hOn hNoOpenW hNoDebt
    · intro r hr e p hObl hNoCar hNoOpen
      have hNoOpenW : ¬ hasOpenAmendment w e p := fun hO =>
        hNoOpen (ensureAmendment_preserves_open w en.emp e en.period p hO)
      have hOn : hasOnCycle w e p := by
        rcases hInv.obligations_valid r hr e p hObl with ⟨hK, hE, hP⟩
        exact ⟨r, hr, hK, hE, hP⟩
      have hDiff : en.emp ≠ e ∨ en.period ≠ p := by
        by_cases hE : en.emp = e
        · by_cases hP : en.period = p
          · exfalso; subst hE; subst hP
            exact hNoOpen (ensureAmendment_covers w en.emp en.period
              (paidOnCycle_of_onCycle_not_held w en.emp en.period en.runSeal hOn hNotHeld))
          · exact Or.inr hP
        · exact Or.inl hE
      rw [hMapRev e p hDiff]
      exact hInv.debt_settles_exact r hr e p hObl hNoCar hNoOpenW

  | @moveEntryDate eid en newP newD hMem hId hActive hNotHeldOld hNotHeldNew _ hNoPend =>
    have hMapRev : ∀ (e : EmpId) (p : Period), (en.emp ≠ e ∨ (en.period ≠ p ∧ newP ≠ p)) →
        duePeriod payDateOf (revertApprovals { w with entries := mapEntry w.entries eid (fun x => { x with period := newP, date := newD, runSeal := none }), amendments := ensureAmendments w en.emp [en.period, newP] }) e p =
        duePeriod payDateOf (revertApprovals w) e p := by
      intro e p hDiff
      unfold duePeriod entriesDue revertApprovals mapEntry; dsimp only; congr 1
      rw [List.map_map]
      apply entriesDue_map_entry_irrelevant w.runs w.entries _ _ e p
      intro x hx hHit
      cases hX : (x.id == eid) with
      | true =>
        have hXEq : x = en := nodup_map_inj hSafe.entryIds_nodup hx hMem ((beq_iff_eq.mp hX).trans hId.symm)
        subst hXEq
        have hNone : w.approvals.find? (fun ap => ap.entryId == x.id) = none :=
          find?_eq_none_of_forall _ _ (fun ap hAp => by simp [hId, hNoPend ap hAp])
        exfalso
        simp only [Function.comp_apply, hX, ↓reduceIte, revertEntry, hNone] at hHit
        rcases hHit with ⟨hE, hP⟩ | ⟨hE, hP⟩ <;> rcases hDiff with hNE | ⟨hNP1, hNP2⟩
        · exact hNE hE
        · exact hNP2 hP
        · exact hNE hE
        · exact hNP1 hP
      | false => simp only [Function.comp_apply, hX, Bool.false_eq_true, ↓reduceIte]
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := ?_
      , ap_before_unsealed_open := fun ap hAp hS hOn =>
          ensureAmendments_preserves_open w en.emp ap.emp [en.period, newP] ap.beforePeriod
            (hInv.ap_before_unsealed_open ap hAp hS hOn)
      , onCycle_unique := hInv.onCycle_unique
      , run_lines_scope := hInv.run_lines_scope
      , amendments_source_valid := ensureAmendments_preserves_source_valid w en.emp [en.period, newP] hInv.amendments_source_valid
      , carried_is_paid_onCycle := hInv.carried_is_paid_onCycle
      , unpaid_carried_has_am := fun r hr hUnp t ht =>
          let ⟨a, ha, hRest⟩ := hInv.unpaid_carried_has_am r hr hUnp t ht
          ⟨a, ensureAmendments_preserves_mem w en.emp [en.period, newP] a ha, hRest⟩
      , deferredFor_subset_onCycle := hInv.deferredFor_subset_onCycle
      , obligations_valid := hInv.obligations_valid
      , fulfilled_is_paid := hInv.fulfilled_is_paid
      , unsealed_implies_open := ?_
      , unpaid_seal_scope := ?_
      , unpaid_offPayout_seals_open := ?_
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · intro ap hAp x hx hXId
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) with
      | true =>
        simp only [hY, ↓reduceIte] at hXId
        exact absurd (hXId.symm.trans (beq_iff_eq.mp hY)) (hNoPend ap hAp)
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hXId ⊢
        exact hInv.ap_after_match ap hAp y hy hXId
    · intro x hx hAct hSeal hOn
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) with
      | true =>
        have hYEq : y = en := nodup_map_inj hSafe.entryIds_nodup hy hMem ((beq_iff_eq.mp hY).trans hId.symm)
        subst hYEq
        simp only [hY, ↓reduceIte] at hOn ⊢
        exact Or.inl (ensureAmendments_covers w y.emp [y.period, newP] newP (by simp)
          (paidOnCycle_of_onCycle_not_held w y.emp newP none hOn hNotHeldNew))
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
        rcases hInv.unsealed_implies_open y hy hAct hSeal hOn with hO | hP
        · exact Or.inl (ensureAmendments_preserves_open w en.emp y.emp [en.period, newP] y.period hO)
        · exact Or.inr hP
    · intro r hr hUnp x hx hS
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) with
      | true => simp [hY] at hS
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hS ⊢
        exact hInv.unpaid_seal_scope r hr hUnp y hy hS
    · intro r hr hUnp hK hCar x hx hAct hSeal hOn
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) with
      | true => simp [hY] at hSeal
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
        exact ensureAmendments_preserves_open w en.emp y.emp [en.period, newP] y.period
          (hInv.unpaid_offPayout_seals_open r hr hUnp hK hCar y hy hAct hSeal hOn)
    · intro e p hOn hNoOpen hNoDebt
      have hNoOpenW : ¬ hasOpenAmendment w e p := fun hO =>
        hNoOpen (ensureAmendments_preserves_open w en.emp e [en.period, newP] p hO)
      have hDiff : en.emp ≠ e ∨ (en.period ≠ p ∧ newP ≠ p) := by
        by_cases hE : en.emp = e
        · subst hE; right
          refine ⟨fun hP1 => ?_, fun hP2 => ?_⟩
          · subst hP1
            exact hNoOpen (ensureAmendments_covers w en.emp [en.period, newP] en.period (by simp)
              (paidOnCycle_of_onCycle_not_held w en.emp en.period en.runSeal hOn hNotHeldOld))
          · subst hP2
            exact hNoOpen (ensureAmendments_covers w en.emp [en.period, newP] newP (by simp)
              (paidOnCycle_of_onCycle_not_held w en.emp newP none hOn hNotHeldNew))
        · exact Or.inl hE
      rw [hMapRev e p hDiff]
      exact hInv.conserves e p hOn hNoOpenW hNoDebt
    · intro r hr e p hObl hNoCar hNoOpen
      have hNoOpenW : ¬ hasOpenAmendment w e p := fun hO =>
        hNoOpen (ensureAmendments_preserves_open w en.emp e [en.period, newP] p hO)
      have hOn : hasOnCycle w e p := by
        rcases hInv.obligations_valid r hr e p hObl with ⟨hK, hE, hP⟩
        exact ⟨r, hr, hK, hE, hP⟩
      have hDiff : en.emp ≠ e ∨ (en.period ≠ p ∧ newP ≠ p) := by
        by_cases hE : en.emp = e
        · subst hE; right
          refine ⟨fun hP1 => ?_, fun hP2 => ?_⟩
          · subst hP1
            exact hNoOpen (ensureAmendments_covers w en.emp [en.period, newP] en.period (by simp)
              (paidOnCycle_of_onCycle_not_held w en.emp en.period en.runSeal hOn hNotHeldOld))
          · subst hP2
            exact hNoOpen (ensureAmendments_covers w en.emp [en.period, newP] newP (by simp)
              (paidOnCycle_of_onCycle_not_held w en.emp newP none hOn hNotHeldNew))
        · exact Or.inl hE
      rw [hMapRev e p hDiff]
      exact hInv.debt_settles_exact r hr e p hObl hNoCar hNoOpenW

  | @deleteEntry eid en hMem hId hActive hNotHeld _ hNoPend =>
    have hMapRev : ∀ (e : EmpId) (p : Period), (en.emp ≠ e ∨ en.period ≠ p) →
        duePeriod payDateOf (revertApprovals { w with entries := mapEntry w.entries eid (fun x => { x with active := false }), amendments := ensureAmendment w en.emp en.period }) e p =
        duePeriod payDateOf (revertApprovals w) e p := by
      intro e p hDiff
      unfold duePeriod entriesDue revertApprovals mapEntry; dsimp only; congr 1
      rw [List.map_map]
      apply entriesDue_map_entry_irrelevant w.runs w.entries _ _ e p
      intro x hx hHit
      cases hX : (x.id == eid) with
      | true =>
        have hXEq : x = en := nodup_map_inj hSafe.entryIds_nodup hx hMem ((beq_iff_eq.mp hX).trans hId.symm)
        subst hXEq
        have hNone : w.approvals.find? (fun ap => ap.entryId == x.id) = none :=
          find?_eq_none_of_forall _ _ (fun ap hAp => by simp [hId, hNoPend ap hAp])
        exfalso
        simp only [Function.comp_apply, hX, ↓reduceIte, revertEntry, hNone] at hHit
        rcases hHit with ⟨hE, hP⟩ | ⟨hE, hP⟩ <;> rcases hDiff with hNE | hNP
        · exact hNE hE
        · exact hNP hP
        · exact hNE hE
        · exact hNP hP
      | false => simp only [Function.comp_apply, hX, Bool.false_eq_true, ↓reduceIte]
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := ?_
      , ap_before_unsealed_open := fun ap hAp hS hOn =>
          ensureAmendment_preserves_open w en.emp ap.emp en.period ap.beforePeriod
            (hInv.ap_before_unsealed_open ap hAp hS hOn)
      , onCycle_unique := hInv.onCycle_unique
      , run_lines_scope := hInv.run_lines_scope
      , amendments_source_valid := ensureAmendment_preserves_source_valid w en.emp en.period hInv.amendments_source_valid
      , carried_is_paid_onCycle := hInv.carried_is_paid_onCycle
      , unpaid_carried_has_am := fun r hr hUnp t ht =>
          let ⟨a, ha, hRest⟩ := hInv.unpaid_carried_has_am r hr hUnp t ht
          ⟨a, ensureAmendment_preserves_mem w en.emp en.period a ha, hRest⟩
      , deferredFor_subset_onCycle := hInv.deferredFor_subset_onCycle
      , obligations_valid := hInv.obligations_valid
      , fulfilled_is_paid := hInv.fulfilled_is_paid
      , unsealed_implies_open := ?_
      , unpaid_seal_scope := ?_
      , unpaid_offPayout_seals_open := ?_
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · intro ap hAp x hx hXId
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) <;>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hXId ⊢ <;>
        exact hInv.ap_after_match ap hAp y hy hXId
    · intro x hx hAct hSeal hOn
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) with
      | true => simp [hY] at hAct
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
        rcases hInv.unsealed_implies_open y hy hAct hSeal hOn with hO | hP
        · exact Or.inl (ensureAmendment_preserves_open w en.emp y.emp en.period y.period hO)
        · exact Or.inr hP
    · intro r hr hUnp x hx hS
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) <;>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hS ⊢ <;>
        exact hInv.unpaid_seal_scope r hr hUnp y hy hS
    · intro r hr hUnp hK hCar x hx hAct hSeal hOn
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) with
      | true => simp [hY] at hAct
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
        exact ensureAmendment_preserves_open w en.emp y.emp en.period y.period
          (hInv.unpaid_offPayout_seals_open r hr hUnp hK hCar y hy hAct hSeal hOn)
    · intro e p hOn hNoOpen hNoDebt
      have hNoOpenW : ¬ hasOpenAmendment w e p := fun hO =>
        hNoOpen (ensureAmendment_preserves_open w en.emp e en.period p hO)
      have hDiff : en.emp ≠ e ∨ en.period ≠ p := by
        by_cases hE : en.emp = e
        · by_cases hP : en.period = p
          · exfalso; subst hE; subst hP
            exact hNoOpen (ensureAmendment_covers w en.emp en.period
              (paidOnCycle_of_onCycle_not_held w en.emp en.period en.runSeal hOn hNotHeld))
          · exact Or.inr hP
        · exact Or.inl hE
      rw [hMapRev e p hDiff]
      exact hInv.conserves e p hOn hNoOpenW hNoDebt
    · intro r hr e p hObl hNoCar hNoOpen
      have hNoOpenW : ¬ hasOpenAmendment w e p := fun hO =>
        hNoOpen (ensureAmendment_preserves_open w en.emp e en.period p hO)
      have hOn : hasOnCycle w e p := by
        rcases hInv.obligations_valid r hr e p hObl with ⟨hK, hE, hP⟩
        exact ⟨r, hr, hK, hE, hP⟩
      have hDiff : en.emp ≠ e ∨ en.period ≠ p := by
        by_cases hE : en.emp = e
        · by_cases hP : en.period = p
          · exfalso; subst hE; subst hP
            exact hNoOpen (ensureAmendment_covers w en.emp en.period
              (paidOnCycle_of_onCycle_not_held w en.emp en.period en.runSeal hOn hNotHeld))
          · exact Or.inr hP
        · exact Or.inl hE
      rw [hMapRev e p hDiff]
      exact hInv.debt_settles_exact r hr e p hObl hNoCar hNoOpenW

  | tamperSeal _ _ => exact hInv

  | @createOnCycleRun g p payDate emps hNdEmp hPayDate hNoUnpGrp hForward hNoPriorSame hNoUnpEmp hNoPendEmp hCarValid =>
    let newRun := onCycleNewRun payDateOf w g p payDate emps
    have hRunsEq : (applyOnCycleRun payDateOf w g p payDate emps).runs = newRun :: w.runs := rfl
    have hDueSame : ∀ e q,
        duePeriod payDateOf (revertApprovals (applyOnCycleRun payDateOf w g p payDate emps)) e q =
        duePeriod payDateOf (revertApprovals w) e q := by
      intro e q
      unfold duePeriod entriesDue revertApprovals
      dsimp only [applyOnCycleRun]; congr 1
      unfold sealEntries; rw [List.map_map (g := revertEntry w.approvals)]
      apply entriesDue_seal_change_irrelevant (newRun :: w.runs) w.runs w.entries _ _ e q
      · intro x _
        dsimp only [Function.comp_apply]
        split
        · exact revertEntry_seal_preserves_fields w.approvals x (some w.nextRunId)
        · exact ⟨rfl, rfl, rfl, rfl⟩
      · intro x hx _ _ _
        dsimp only [Function.comp_apply]
        have hOffIds :
            ((newRun :: w.runs).filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id) =
            (w.runs.filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id) := rfl
        rw [hOffIds]
        cases hCont : ((w.entries.filter fun en_1 =>
              en_1.active && emps.contains en_1.emp && en_1.runSeal.isNone &&
              (en_1.period == p ||
                ((w.amendments.filter fun a => a.carrier.isNone && a.emp == en_1.emp).map (·.period)).eraseDups.contains en_1.period)
            ).map (·.id)).contains x.id with
        | true =>
          simp only [↓reduceIte]
          unfold revertEntry
          cases hF : w.approvals.find? (fun ap => ap.entryId == x.id) with
          | some ap => rfl
          | none =>
            have hXSealNone : x.runSeal = none := by
              rw [List.contains_iff_mem, List.mem_map] at hCont
              rcases hCont with ⟨y, hyF, hyId⟩
              rw [List.mem_filter] at hyF
              have hYEq : y = x := nodup_map_inj hSafe.entryIds_nodup hyF.1 hx hyId
              subst hYEq
              have hP := hyF.2
              simp only [Bool.and_eq_true, Option.isNone_iff_eq_none] at hP
              exact hP.1.2
            simp [hXSealNone]
            intro r hr _ _
            exact Nat.ne_of_lt (hSafe.runIds_lt r hr)
        | false =>
          simp only [Bool.false_eq_true, ↓reduceIte]
    have hNewNotPrior : ∀ e ∈ emps, ¬ hasOnCycle w e p := by
      intro e hE ⟨r, hr, hK, hRE, hRP⟩
      exact hNoPriorSame r hr e hE hK hRE hRP
    have hDueEmp : ∀ e ∈ emps, ∀ q, duePeriod payDateOf (revertApprovals w) e q = duePeriod payDateOf w e q := by
      intro e hE q
      unfold duePeriod; congr 1
      apply entriesDue_revertApprovals_eq w e q hApEmp hInv.ap_after_match
      intro ⟨ap, hAp, hApE, _⟩
      exact hNoPendEmp e hE ⟨ap, hAp, hApE⟩
    have hKeepOpenNotInEmps : ∀ e q, e ∉ emps → hasOpenAmendment w e q →
        hasOpenAmendment (applyOnCycleRun payDateOf w g p payDate emps) e q := by
      intro e q hNotIn ⟨a, ha, hCar, hAE, hAP⟩
      refine ⟨a, ?_, hCar, hAE, hAP⟩
      dsimp only [applyOnCycleRun]
      apply List.mem_append_right
      unfold closeAmendments
      apply List.mem_map.mpr
      refine ⟨a, ha, ?_⟩
      have hNotInC : ((w.amendments.filter fun a => a.carrier.isNone && emps.contains a.emp).map fun a => (a.emp, a.group, a.period)).contains (a.emp, a.group, a.period) = false := by
        apply contains_eq_false_of_not_mem
        rw [List.mem_map]
        intro ⟨b, hbF, hEq⟩
        rw [List.mem_filter] at hbF
        have hBE : b.emp = a.emp := congrArg Prod.fst hEq
        simp only [Bool.and_eq_true, List.contains_iff_mem] at hbF
        exact hNotIn (hAE ▸ hBE ▸ hbF.2.2)
      simp only [hNotInC, Bool.and_false, Bool.false_eq_true, ↓reduceIte]
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := ?_
      , ap_before_unsealed_open := ?_
      , onCycle_unique := ?_
      , run_lines_scope := ?_
      , amendments_source_valid := ?_
      , carried_is_paid_onCycle := ?_
      , unpaid_carried_has_am := ?_
      , deferredFor_subset_onCycle := ?_
      , obligations_valid := ?_
      , fulfilled_is_paid := fun e q hFul =>
          let ⟨r, hr, hK, hSt, hE, hP⟩ := hInv.fulfilled_is_paid e q hFul
          ⟨r, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr, hK, hSt, hE, hP⟩
      , unsealed_implies_open := ?_
      , unpaid_seal_scope := ?_
      , unpaid_offPayout_seals_open := ?_
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · intro ap hAp x hx hXId
      dsimp only [applyOnCycleRun] at hx; unfold sealEntries at hx; rw [List.mem_map] at hx
      rcases hx with ⟨y, hy, rfl⟩
      cases hC : List.contains _ y.id <;>
        simp only [hC, Bool.false_eq_true, ↓reduceIte] at hXId ⊢ <;>
        exact hInv.ap_after_match ap hAp y hy hXId
    · intro ap hAp hS hOn
      have hApNotIn : ap.emp ∉ emps := fun hIn => hNoPendEmp ap.emp hIn ⟨ap, hAp, rfl⟩
      have hOnW : hasOnCycle w ap.emp ap.beforePeriod := by
        rcases hOn with ⟨r₀, hr₀, hK₀, hE₀, hP₀⟩
        rw [hRunsEq] at hr₀
        rcases List.mem_cons.mp hr₀ with rfl | hT
        · exact absurd hE₀ hApNotIn
        · exact ⟨r₀, hT, hK₀, hE₀, hP₀⟩
      exact hKeepOpenNotInEmps ap.emp ap.beforePeriod hApNotIn
        (hInv.ap_before_unsealed_open ap hAp hS hOnW)
    · intro r₁ h₁ r₂ h₂ hK₁ hK₂ e hE₁ hE₂ hP
      rw [hRunsEq] at h₁ h₂
      rcases List.mem_cons.mp h₁ with rfl | hT₁ <;> rcases List.mem_cons.mp h₂ with rfl | hT₂
      · rfl
      · exfalso; exact hNoPriorSame r₂ hT₂ e hE₁ hK₂ hE₂ hP.symm
      · exfalso; exact hNoPriorSame r₁ hT₁ e hE₂ hK₁ hE₁ hP
      · exact hInv.onCycle_unique r₁ hT₁ r₂ hT₂ hK₁ hK₂ e hE₁ hE₂ hP
    · intro r hr e q s hNotOwn hNotCar
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · apply runLinesFor_onCycle_zero
        by_cases hE : e ∈ emps
        · right
          refine ⟨fun hQP => hNotOwn ⟨rfl, hE, hQP.symm⟩, ?_⟩
          intro ⟨a, ha, hCar, hAE, hAP⟩
          apply hNotCar (a.emp, a.group, a.period)
          · exact List.mem_map.mpr ⟨a, List.mem_filter.mpr ⟨ha, by simp [hCar, hAE, hE]⟩, rfl⟩
          · exact ⟨hAE, hAP⟩
        · exact Or.inl hE
      · exact hInv.run_lines_scope r hT e q s hNotOwn hNotCar
    · intro a ha
      dsimp only [applyOnCycleRun] at ha; rw [List.mem_append] at ha
      rcases ha with hD | hCl
      · rw [List.mem_map] at hD; rcases hD with ⟨e', hE', rfl⟩
        have hE'Mem := hE'
        rw [List.mem_map] at hE'; rcases hE' with ⟨⟨e'', res⟩, hF, rfl⟩
        rw [List.mem_filter] at hF; rw [List.mem_map] at hF
        rcases hF.1 with ⟨e''', hInE, hPair⟩
        injection hPair with hEqE _
        exact ⟨newRun, by rw [hRunsEq]; exact List.mem_cons_self, rfl, hEqE ▸ hInE, rfl, rfl,
               Or.inr ⟨rfl, hE'Mem⟩⟩
      · unfold closeAmendments at hCl; rw [List.mem_map] at hCl; rcases hCl with ⟨x, hx, rfl⟩
        rcases hInv.amendments_source_valid x hx with ⟨r₀, hr₀, hK₀, hE₀, hP₀, hG₀, hSt₀⟩
        cases hCond : (x.carrier.isNone &&
            ((w.amendments.filter fun a => a.carrier.isNone && emps.contains a.emp).map fun a => (a.emp, a.group, a.period)).contains (x.emp, x.group, x.period)) with
        | true =>
          simp only [↓reduceIte]
          have hXInE : x.emp ∈ emps := by
            simp only [Bool.and_eq_true, List.contains_iff_mem, List.mem_map] at hCond
            rcases hCond.2 with ⟨b, hbF, hEq⟩
            rw [List.mem_filter] at hbF
            have hBE : b.emp = x.emp := congrArg Prod.fst hEq
            simp only [Bool.and_eq_true, List.contains_iff_mem] at hbF
            exact hBE ▸ hbF.2.2
          have hPaid₀ : r₀.state = .paid := by
            cases hS : r₀.state with
            | paid => rfl
            | unpaid => exact absurd ⟨r₀, hr₀, hS, hE₀⟩ (hNoUnpEmp x.emp hXInE)
          exact ⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hK₀, hE₀, hP₀, hG₀, Or.inl hPaid₀⟩
        | false =>
          simp only [Bool.false_eq_true, ↓reduceIte]
          exact ⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hK₀, hE₀, hP₀, hG₀, hSt₀⟩
    · intro r hr t ht
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · dsimp only [newRun, onCycleNewRun] at ht
        rw [List.mem_map] at ht; rcases ht with ⟨a, haF, rfl⟩
        rw [List.mem_filter] at haF
        simp only [Bool.and_eq_true, Option.isNone_iff_eq_none, List.contains_iff_mem] at haF
        rcases hInv.amendments_source_valid a haF.1 with ⟨r₀, hr₀, hK₀, hE₀, hP₀, hG₀, _⟩
        have hPaid₀ : r₀.state = .paid := by
          cases hS : r₀.state with
          | paid => rfl
          | unpaid => exact absurd ⟨r₀, hr₀, hS, hE₀⟩ (hNoUnpEmp a.emp haF.2.2)
        exact ⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hK₀, hPaid₀, hE₀, hP₀, hG₀⟩
      · rcases hInv.carried_is_paid_onCycle r hT t ht with ⟨r₀, hr₀, hK₀, hSt₀, hE₀, hP₀, hG₀⟩
        exact ⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hK₀, hSt₀, hE₀, hP₀, hG₀⟩
    · intro r hr hUnp t ht
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · dsimp only [newRun, onCycleNewRun] at ht
        rw [List.mem_map] at ht; rcases ht with ⟨a, haF, rfl⟩
        rw [List.mem_filter] at haF
        simp only [Bool.and_eq_true, Option.isNone_iff_eq_none, List.contains_iff_mem] at haF
        refine ⟨{ a with carrier := some w.nextRunId }, ?_, rfl, rfl, rfl, rfl⟩
        dsimp only [applyOnCycleRun]; apply List.mem_append_right; unfold closeAmendments
        apply List.mem_map.mpr; refine ⟨a, haF.1, ?_⟩
        have hCond : (a.carrier.isNone &&
            ((w.amendments.filter fun a => a.carrier.isNone && emps.contains a.emp).map fun a => (a.emp, a.group, a.period)).contains (a.emp, a.group, a.period)) = true := by
          simp only [Bool.and_eq_true, Option.isNone_iff_eq_none, List.contains_iff_mem, List.mem_map]
          exact ⟨haF.2.1, a, List.mem_filter.mpr ⟨haF.1, by simp [haF.2.1, haF.2.2]⟩, rfl⟩
        simp only [hCond, ↓reduceIte]
      · rcases hInv.unpaid_carried_has_am r hT hUnp t ht with ⟨a, ha, hCar, hAE, hAG, hAP⟩
        refine ⟨a, ?_, hCar, hAE, hAG, hAP⟩
        dsimp only [applyOnCycleRun]; apply List.mem_append_right; unfold closeAmendments
        apply List.mem_map.mpr; exact ⟨a, ha, by simp [hCar]⟩
    · intro r hr e hDef
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · dsimp only [newRun, onCycleNewRun] at hDef
        rw [List.mem_map] at hDef; rcases hDef with ⟨⟨e', res⟩, hF, rfl⟩
        rw [List.mem_filter] at hF; rw [List.mem_map] at hF
        rcases hF.1 with ⟨e'', hInE, hPair⟩
        injection hPair with hEqE _
        exact ⟨rfl, hEqE ▸ hInE⟩
      · exact hInv.deferredFor_subset_onCycle r hT e hDef
    · intro r hr e q hObl
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · dsimp only [newRun, onCycleNewRun] at hObl
        rw [List.mem_map] at hObl; rcases hObl with ⟨⟨e', res⟩, hF, hPairEq⟩
        injection hPairEq with hE hQ
        rw [List.mem_filter] at hF; rw [List.mem_map] at hF
        rcases hF.1 with ⟨e'', hInE, hP2⟩
        injection hP2 with hEqE _
        exact ⟨rfl, hE ▸ hEqE ▸ hInE, hQ⟩
      · exact hInv.obligations_valid r hT e q hObl
    · intro en hMem hAct hSeal hOn
      dsimp only [applyOnCycleRun] at hMem; unfold sealEntries at hMem; rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, rfl⟩
      cases hCont : ((w.entries.filter fun en_1 =>
            en_1.active && emps.contains en_1.emp && en_1.runSeal.isNone &&
            (en_1.period == p ||
              ((w.amendments.filter fun a => a.carrier.isNone && a.emp == en_1.emp).map (·.period)).eraseDups.contains en_1.period)
          ).map (·.id)).contains x.id with
      | true => simp only [hCont, ↓reduceIte] at hSeal; contradiction
      | false =>
        simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
        by_cases hInE : x.emp ∈ emps
        · exfalso
          have hPerHit : (x.period == p ||
              ((w.amendments.filter fun a => a.carrier.isNone && a.emp == x.emp).map (·.period)).eraseDups.contains x.period) = true := by
            by_cases hXP : x.period = p
            · simp [hXP]
            · have hOnW : hasOnCycle w x.emp x.period := by
                rcases hOn with ⟨r₀, hr₀, hK₀, hE₀, hP₀⟩
                rw [hRunsEq] at hr₀
                rcases List.mem_cons.mp hr₀ with rfl | hT
                · exact absurd hP₀.symm hXP
                · exact ⟨r₀, hT, hK₀, hE₀, hP₀⟩
              rcases hInv.unsealed_implies_open x hx hAct hSeal hOnW with ⟨a, ha, hCar, hAE, hAP⟩ | ⟨ap, hAp, hApId⟩
              · simp only [Bool.or_eq_true, List.contains_iff_mem, List.mem_eraseDups, List.mem_map]
                exact Or.inr ⟨a, List.mem_filter.mpr ⟨ha, by simp [hCar, hAE]⟩, hAP⟩
              · exact absurd ⟨ap, hAp, (hApEmp ap hAp x hx hApId.symm).symm⟩ (hNoPendEmp x.emp hInE)
          have hTrue : ((w.entries.filter fun en_1 =>
                en_1.active && emps.contains en_1.emp && en_1.runSeal.isNone &&
                (en_1.period == p ||
                  ((w.amendments.filter fun a => a.carrier.isNone && a.emp == en_1.emp).map (·.period)).eraseDups.contains en_1.period)
              ).map (·.id)).contains x.id = true := by
            rw [List.contains_iff_mem, List.mem_map]
            refine ⟨x, List.mem_filter.mpr ⟨hx, ?_⟩, rfl⟩
            simp only [Bool.and_eq_true, Option.isNone_iff_eq_none, List.contains_iff_mem]
            exact ⟨⟨⟨hAct, hInE⟩, hSeal⟩, hPerHit⟩
          rw [hCont] at hTrue; contradiction
        · have hOnW : hasOnCycle w x.emp x.period := by
            rcases hOn with ⟨r₀, hr₀, hK₀, hE₀, hP₀⟩
            rw [hRunsEq] at hr₀
            rcases List.mem_cons.mp hr₀ with rfl | hT
            · exact absurd hE₀ hInE
            · exact ⟨r₀, hT, hK₀, hE₀, hP₀⟩
          rcases hInv.unsealed_implies_open x hx hAct hSeal hOnW with hO | hPend
          · exact Or.inl (hKeepOpenNotInEmps x.emp x.period hInE hO)
          · exact Or.inr hPend
    · intro r hr hUnp en hMem hSeal
      dsimp only [applyOnCycleRun] at hMem; unfold sealEntries at hMem; rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, rfl⟩
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · cases hCont : ((w.entries.filter fun en_1 =>
              en_1.active && emps.contains en_1.emp && en_1.runSeal.isNone &&
              (en_1.period == p ||
                ((w.amendments.filter fun a => a.carrier.isNone && a.emp == en_1.emp).map (·.period)).eraseDups.contains en_1.period)
            ).map (·.id)).contains x.id with
        | true =>
          simp only [↓reduceIte]
          rw [List.contains_iff_mem, List.mem_map] at hCont
          rcases hCont with ⟨y, hyF, hyId⟩
          rw [List.mem_filter] at hyF
          have hYEq : y = x := nodup_map_inj hSafe.entryIds_nodup hyF.1 hx hyId
          subst hYEq
          have hP := hyF.2
          simp only [Bool.and_eq_true, List.contains_iff_mem, Bool.or_eq_true, beq_iff_eq,
                     List.mem_eraseDups, List.mem_map] at hP
          rcases hP.2 with hXP | ⟨a, haF, hAP⟩
          · exact Or.inl ⟨rfl, hP.1.1.2, hXP⟩
          · rw [List.mem_filter] at haF
            simp only [Bool.and_eq_true, Option.isNone_iff_eq_none, beq_iff_eq] at haF
            right; right
            refine ⟨(a.emp, a.group, a.period), ?_, haF.2.2, hAP⟩
            dsimp only [newRun, onCycleNewRun]
            exact List.mem_map.mpr ⟨a, List.mem_filter.mpr ⟨haF.1, by simp [haF.2.1, haF.2.2, hP.1.1.2]⟩, rfl⟩
        | false =>
          simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hSeal
          rcases hSafe.seals_valid x hx newRun.id hSeal with ⟨r₀, hr₀, hrId₀, _⟩
          exact absurd hrId₀ (Nat.ne_of_lt (hSafe.runIds_lt r₀ hr₀))
      · cases hCont : List.contains _ x.id with
        | true =>
          simp only [hCont, ↓reduceIte] at hSeal
          injection hSeal with hIdEq
          exact absurd hIdEq.symm (Nat.ne_of_lt (hSafe.runIds_lt r hT))
        | false =>
          simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
          exact hInv.unpaid_seal_scope r hT hUnp x hx hSeal
    · intro r hr hUnp hK hCar en hMem hAct hSeal hOn
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · simp [newRun, onCycleNewRun] at hK
      · dsimp only [applyOnCycleRun] at hMem; unfold sealEntries at hMem; rw [List.mem_map] at hMem
        rcases hMem with ⟨x, hx, rfl⟩
        cases hCont : List.contains _ x.id with
        | true =>
          simp only [hCont, ↓reduceIte] at hSeal
          injection hSeal with hIdEq
          exact absurd hIdEq.symm (Nat.ne_of_lt (hSafe.runIds_lt r hT))
        | false =>
          simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
          have hXEmpNotIn : x.emp ∉ emps := by
            intro hIn
            rcases hSafe.seals_valid x hx r.id hSeal with ⟨r', hr', hr'Id, hr'Emp⟩
            have hEqR : r' = r := nodup_map_inj hSafe.runIds_nodup hr' hT hr'Id
            subst hEqR
            exact hNoUnpEmp x.emp hIn ⟨r', hT, hUnp, hr'Emp⟩
          have hOnW : hasOnCycle w x.emp x.period := by
            rcases hOn with ⟨r₀, hr₀, hK₀, hE₀, hP₀⟩
            rw [hRunsEq] at hr₀
            rcases List.mem_cons.mp hr₀ with rfl | hT₀
            · exact absurd hE₀ hXEmpNotIn
            · exact ⟨r₀, hT₀, hK₀, hE₀, hP₀⟩
          exact hKeepOpenNotInEmps x.emp x.period hXEmpNotIn
            (hInv.unpaid_offPayout_seals_open r hT hUnp hK hCar x hx hAct hSeal hOnW)
    · intro e q hOn hNoOpen hNoDebt
      rw [hDueSame e q]
      have hSettledEq : isRecoverySettled (applyOnCycleRun payDateOf w g p payDate emps) e q = isRecoverySettled w e q := rfl
      rw [hSettledEq]
      by_cases hInE : e ∈ emps
      · by_cases hQP : q = p
        · subst hQP
          rw [hDueEmp e hInE q]
          have hNoPrior : paidForPeriod w.runs e q (isRecoverySettled w e q) = 0 := by
            unfold paidForPeriod
            apply sumInts_map_zero
            intro r hr
            exact hInv.no_lines_without_onCycle e q (hNewNotPrior e hInE) r hr _
          let cp : List Period :=
            ((w.amendments.filter fun a => a.carrier.isNone && a.emp == e).map (·.period)).eraseDups
          have hRecZero : (priceEmployeeOnCycle payDateOf w q e cp).2.2.1 = 0 := by
            have hNonneg : (priceEmployeeOnCycle payDateOf w q e cp).2.2.1 ≥ 0 := by
              unfold priceEmployeeOnCycle; exact recoveryClamp_recovery_nonneg _
            apply Classical.byContradiction
            intro hNeZ
            have hPos : (priceEmployeeOnCycle payDateOf w q e cp).2.2.1 > 0 := by omega
            have hAcc := priceEmployeeOnCycle_recovery_accounted payDateOf w q e cp hPos
            rcases hAcc.2 with ⟨hDef, _⟩ | ⟨_, hObl⟩
            · apply hNoOpen
              refine ⟨{ emp := e, group := g, period := q, carrier := none }, ?_, rfl, rfl, rfl⟩
              dsimp only [applyOnCycleRun]; apply List.mem_append_left
              apply List.mem_map.mpr; refine ⟨e, ?_, rfl⟩
              apply List.mem_map.mpr
              refine ⟨(e, priceEmployeeOnCycle payDateOf w q e cp), ?_, rfl⟩
              exact List.mem_filter.mpr ⟨List.mem_map.mpr ⟨e, hInE, rfl⟩, hDef⟩
            · apply hNoDebt
              refine ⟨⟨newRun, by rw [hRunsEq]; exact List.mem_cons_self, ?_⟩, ?_⟩
              · dsimp only [newRun, onCycleNewRun]
                apply List.mem_map.mpr
                refine ⟨(e, priceEmployeeOnCycle payDateOf w q e cp), ?_, rfl⟩
                exact List.mem_filter.mpr ⟨List.mem_map.mpr ⟨e, hInE, rfl⟩, hObl⟩
              · intro hFul
                exact hNewNotPrior e hInE (hasOnCycle_of_paid (hInv.fulfilled_is_paid e q hFul))
          exact onCycle_own_exact payDateOf w g q payDate emps e _ hNdEmp hInE
            (fun a ha hCar hAE => hCarValid a ha hCar (hAE ▸ hInE)) hNoPrior (Or.inr hRecZero)
        · by_cases hOpenW : hasOpenAmendment w e q
          · rw [hDueEmp e hInE q]
            have hLt : q < p := by
              rcases hOpenW with ⟨a, ha, hCar, hAE, hAP⟩
              exact hAP ▸ hCarValid a ha hCar (hAE ▸ hInE)
            exact onCycle_carried_telescopes payDateOf w g p payDate emps e q hNdEmp hInE hOpenW hLt
          · rw [hRunsEq, paidForPeriod_cons,
                runLinesFor_onCycle_zero payDateOf w g p payDate emps e q _ (Or.inr ⟨hQP, hOpenW⟩), Int.zero_add]
            have hOnW : hasOnCycle w e q := by
              rcases hOn with ⟨r₀, hr₀, hK₀, hE₀, hP₀⟩
              rw [hRunsEq] at hr₀
              rcases List.mem_cons.mp hr₀ with rfl | hT
              · exact absurd hP₀.symm hQP
              · exact ⟨r₀, hT, hK₀, hE₀, hP₀⟩
            have hNoDebtW : ¬ hasUnrecoveredDebt w e q := fun ⟨⟨r₀, hr₀, hO₀⟩, hNF⟩ =>
              hNoDebt ⟨⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hO₀⟩, hNF⟩
            exact hInv.conserves e q hOnW hOpenW hNoDebtW
      · rw [hRunsEq, paidForPeriod_cons,
            runLinesFor_onCycle_zero payDateOf w g p payDate emps e q _ (Or.inl hInE), Int.zero_add]
        have hOnW : hasOnCycle w e q := by
          rcases hOn with ⟨r₀, hr₀, hK₀, hE₀, hP₀⟩
          rw [hRunsEq] at hr₀
          rcases List.mem_cons.mp hr₀ with rfl | hT
          · exact absurd hE₀ hInE
          · exact ⟨r₀, hT, hK₀, hE₀, hP₀⟩
        have hNoOpenW : ¬ hasOpenAmendment w e q := fun hO =>
          hNoOpen (hKeepOpenNotInEmps e q hInE hO)
        have hNoDebtW : ¬ hasUnrecoveredDebt w e q := fun ⟨⟨r₀, hr₀, hO₀⟩, hNF⟩ =>
          hNoDebt ⟨⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hO₀⟩, hNF⟩
        exact hInv.conserves e q hOnW hNoOpenW hNoDebtW
    · intro r hr e q hObl hNoCar hNoOpen
      rw [hDueSame e q]
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · have hOblV : e ∈ emps ∧ q = p := by
          dsimp only [newRun, onCycleNewRun] at hObl
          rw [List.mem_map] at hObl; rcases hObl with ⟨⟨e', res⟩, hF, hPairEq⟩
          injection hPairEq with hE hQ
          rw [List.mem_filter] at hF; rw [List.mem_map] at hF
          rcases hF.1 with ⟨e'', hInE, hP2⟩
          injection hP2 with hEqE _
          exact ⟨hE ▸ hEqE ▸ hInE, hQ.symm⟩
        rcases hOblV with ⟨hInE, rfl⟩
        rw [hDueEmp e hInE q]
        have hNoPrior : paidForPeriod w.runs e q true = 0 := by
          unfold paidForPeriod
          apply sumInts_map_zero
          intro r₀ hr₀
          exact hInv.no_lines_without_onCycle e q (hNewNotPrior e hInE) r₀ hr₀ true
        exact onCycle_own_exact payDateOf w g q payDate emps e true hNdEmp hInE
          (fun a ha hCar hAE => hCarValid a ha hCar (hAE ▸ hInE)) hNoPrior (Or.inl rfl)
      · have hNoCarW : ∀ r' ∈ w.runs, ∀ t ∈ r'.carriedAmendments, ¬ (t.1 = e ∧ t.2.2 = q) :=
          fun r' hr' => hNoCar r' (by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr')
        have hNotNewCar : ∀ t ∈ newRun.carriedAmendments, ¬ (t.1 = e ∧ t.2.2 = q) :=
          hNoCar newRun (by rw [hRunsEq]; exact List.mem_cons_self)
        have hNotNewOwn : ¬ (e ∈ emps ∧ q = p) := by
          intro ⟨hInE, rfl⟩
          rcases hInv.obligations_valid r hT e q hObl with ⟨hK, hRE, hRP⟩
          exact hNoPriorSame r hT e hInE hK hRE hRP
        have hNoOpenW : ¬ hasOpenAmendment w e q := by
          intro ⟨a, ha, hCar, hAE, hAP⟩
          by_cases hInE : e ∈ emps
          · apply hNotNewCar (a.emp, a.group, a.period)
            · exact List.mem_map.mpr ⟨a, List.mem_filter.mpr ⟨ha, by simp [hCar, hAE, hInE]⟩, rfl⟩
            · exact ⟨hAE, hAP⟩
          · exact hNoOpen (hKeepOpenNotInEmps e q hInE ⟨a, ha, hCar, hAE, hAP⟩)
        have hZeroNew : runLinesFor newRun e q true = 0 := by
          apply runLinesFor_onCycle_zero
          by_cases hInE : e ∈ emps
          · exact Or.inr ⟨fun hQP => hNotNewOwn ⟨hInE, hQP⟩, hNoOpenW⟩
          · exact Or.inl hInE
        rw [hRunsEq, paidForPeriod_cons, hZeroNew, Int.zero_add]
        exact hInv.debt_settles_exact r hT e q hObl hNoCarW hNoOpenW

  | @createOffCycleRun g p payDate emps carried offEids hNdEmp hNdCar hNonEmpty hExcl hNoUnpEmp hNoPendEmp hCarOpen hOffValid hNonNeg =>
    let newRun := offCycleNewRun payDateOf w g p payDate emps carried offEids
    let carriedEids := (w.entries.filter fun en =>
      en.active && en.runSeal.isNone &&
      carried.any fun t => t.1 == en.emp && t.2.2 == en.period).map (·.id)
    let allSealed := offEids ++ carriedEids
    have hRunsEq : (applyOffCycleRun payDateOf w g p payDate emps carried offEids).runs = newRun :: w.runs := rfl
    have hHasOnEq : ∀ e q, hasOnCycle (applyOffCycleRun payDateOf w g p payDate emps carried offEids) e q ↔ hasOnCycle w e q := by
      intro e q
      constructor
      · intro ⟨r, hr, hK, hE, hP⟩
        rw [hRunsEq] at hr
        rcases List.mem_cons.mp hr with rfl | hT
        · simp [newRun, offCycleNewRun] at hK
        · exact ⟨r, hT, hK, hE, hP⟩
      · intro ⟨r, hr, hK, hE, hP⟩
        exact ⟨r, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr, hK, hE, hP⟩
    have hDueEmp : ∀ e ∈ emps, ∀ q, duePeriod payDateOf (revertApprovals w) e q = duePeriod payDateOf w e q := by
      intro e hE q
      unfold duePeriod; congr 1
      apply entriesDue_revertApprovals_eq w e q hApEmp hInv.ap_after_match
      intro ⟨ap, hAp, hApE, _⟩
      exact hNoPendEmp e hE ⟨ap, hAp, hApE⟩
    have hDueCarrier : offEids = [] → ∀ e q,
        duePeriod payDateOf (revertApprovals (applyOffCycleRun payDateOf w g p payDate emps carried offEids)) e q =
        duePeriod payDateOf (revertApprovals w) e q := by
      intro hOffNil e q
      subst hOffNil
      have hCarNonEmpty : carried ≠ [] := by
        rcases hNonEmpty with h | h
        · exact h
        · exact absurd rfl h
      have hOffId : ((offCycleNewRun payDateOf w g p payDate emps carried [] :: w.runs).filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id) =
          (w.runs.filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id) := by
        simp only [List.filter_cons, offCycleNewRun]
        have hNotE : carried.isEmpty = false := by
          cases carried with
          | nil => exact absurd rfl hCarNonEmpty
          | cons _ _ => rfl
        simp [hNotE]
      unfold duePeriod entriesDue revertApprovals
      dsimp only [applyOffCycleRun]; congr 1
      unfold sealEntries; rw [List.map_map]
      apply entriesDue_seal_change_irrelevant (offCycleNewRun payDateOf w g p payDate emps carried [] :: w.runs) w.runs w.entries _ _ e q
      · intro x _
        dsimp only [Function.comp_apply]
        split
        · exact revertEntry_seal_preserves_fields w.approvals x (some w.nextRunId)
        · exact ⟨rfl, rfl, rfl, rfl⟩
      · intro x hx _ _ _
        dsimp only [Function.comp_apply]
        rw [hOffId]
        cases hCont : (([] : List EntryId) ++ (w.entries.filter fun (en : Entry) =>
              en.active && en.runSeal.isNone &&
              carried.any fun t => t.1 == en.emp && t.2.2 == en.period).map (fun (en : Entry) => en.id)).contains x.id with
        | true =>
          simp only [↓reduceIte]
          unfold revertEntry
          cases w.approvals.find? (fun ap => ap.entryId == x.id) with
          | some _ => rfl
          | none =>
            have hXSealNone : x.runSeal = none := by
              rw [List.nil_append, List.contains_iff_mem, List.mem_map] at hCont
              rcases hCont with ⟨y, hyF, hyId⟩
              rw [List.mem_filter] at hyF
              have hYEq : y = x := nodup_map_inj hSafe.entryIds_nodup hyF.1 hx hyId
              subst hYEq
              have hP := hyF.2
              simp only [Bool.and_eq_true, Option.isNone_iff_eq_none] at hP
              exact hP.1.2
            simp [hXSealNone]
            intro r hr _ _
            exact Nat.ne_of_lt (hSafe.runIds_lt r hr)
        | false =>
          simp only [Bool.false_eq_true, ↓reduceIte]
    have hDuePayoutNoOpen : carried = [] → ∀ e q, hasOnCycle w e q → ¬ hasOpenAmendment w e q →
        duePeriod payDateOf (revertApprovals (applyOffCycleRun payDateOf w g p payDate emps carried offEids)) e q =
        duePeriod payDateOf (revertApprovals w) e q := by
      intro hCarNil e q hOnW hNoOpenW
      unfold duePeriod entriesDue revertApprovals
      dsimp only [applyOffCycleRun]; congr 1
      unfold sealEntries; rw [List.map_map]
      apply entriesDue_seal_change_irrelevant (newRun :: w.runs) w.runs w.entries _ _ e q
      · intro x _
        dsimp only [Function.comp_apply]
        split
        · exact revertEntry_seal_preserves_fields w.approvals x (some w.nextRunId)
        · exact ⟨rfl, rfl, rfl, rfl⟩
      · intro x hx hActG hEmpG hPerG
        dsimp only [Function.comp_apply]
        have hCarEidsNil : (w.entries.filter fun en =>
            en.active && en.runSeal.isNone &&
            carried.any fun t => t.1 == en.emp && t.2.2 == en.period).map (·.id) = [] := by
          simp [hCarNil]
        rw [hCarEidsNil, List.append_nil]
        cases hCont : offEids.contains x.id with
        | true =>
          exfalso
          rcases hOffValid x.id (List.contains_iff_mem.mp hCont) with ⟨y, hy, hyId, hyAct, hySeal, hyEmp⟩
          have hYEq : y = x := nodup_map_inj hSafe.entryIds_nodup hy hx hyId
          subst hYEq
          have hNoApX : w.approvals.find? (fun ap => ap.entryId == y.id) = none := by
            apply find?_eq_none_of_forall; intro ap hAp
            by_cases hIdEq : ap.entryId = y.id
            · exfalso; exact hNoPendEmp y.emp hyEmp ⟨ap, hAp, (hApEmp ap hAp y hy hIdEq.symm).symm⟩
            · simp [hIdEq]
          simp only [revertEntry, hNoApX] at hActG hEmpG hPerG
          subst hEmpG; subst hPerG
          rcases hInv.unsealed_implies_open y hy hyAct hySeal hOnW with hO | ⟨ap, hAp, hApId⟩
          · exact hNoOpenW hO
          · exact hNoPendEmp y.emp hyEmp ⟨ap, hAp, (hApEmp ap hAp y hy hApId.symm).symm⟩
        | false =>
          simp only [Bool.false_eq_true, ↓reduceIte]
          cases hSealG : (revertEntry w.approvals x).runSeal with
          | none => rfl
          | some rid =>
            have hNeNext : rid ≠ w.nextRunId := by
              unfold revertEntry at hSealG
              cases hFind : w.approvals.find? (fun ap => ap.entryId == x.id) with
              | none =>
                rw [hFind] at hSealG
                rcases hSafe.seals_valid x hx rid hSealG with ⟨r₀, hr₀, hrId₀, _⟩
                exact hrId₀ ▸ Nat.ne_of_lt (hSafe.runIds_lt r₀ hr₀)
              | some ap =>
                rw [hFind] at hSealG
                rcases hApSeals ap (List.mem_of_find?_eq_some hFind) rid hSealG with ⟨r₀, hr₀, hrId₀, _⟩
                exact hrId₀ ▸ Nat.ne_of_lt (hSafe.runIds_lt r₀ hr₀)
            simp only [List.filter_cons]
            split
            · simp only [List.map_cons, List.contains_cons]
              have hB : (rid == newRun.id) = false := by
                simp only [newRun, offCycleNewRun, beq_eq_false_iff_ne]; exact hNeNext
              rw [hB]; rfl
            · rfl
    have hKeepOpenNotInCar : ∀ e q, (∀ t ∈ carried, ¬ (t.1 = e ∧ t.2.2 = q)) →
        hasOpenAmendment w e q →
        hasOpenAmendment (applyOffCycleRun payDateOf w g p payDate emps carried offEids) e q := by
      intro e q hNotIn ⟨a, ha, hCar, hAE, hAP⟩
      refine ⟨a, ?_, hCar, hAE, hAP⟩
      dsimp only [applyOffCycleRun]; unfold closeAmendments
      apply List.mem_map.mpr; refine ⟨a, ha, ?_⟩
      have hF : carried.contains (a.emp, a.group, a.period) = false := by
        apply contains_eq_false_of_not_mem
        intro hIn; exact hNotIn _ hIn ⟨hAE, hAP⟩
      simp only [hF, Bool.and_false, Bool.false_eq_true, ↓reduceIte]
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := ?_
      , ap_before_unsealed_open := ?_
      , onCycle_unique := ?_
      , run_lines_scope := ?_
      , amendments_source_valid := ?_
      , carried_is_paid_onCycle := ?_
      , unpaid_carried_has_am := ?_
      , deferredFor_subset_onCycle := ?_
      , obligations_valid := ?_
      , fulfilled_is_paid := fun e q hFul =>
          let ⟨r, hr, hK, hSt, hE, hP⟩ := hInv.fulfilled_is_paid e q hFul
          ⟨r, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr, hK, hSt, hE, hP⟩
      , unsealed_implies_open := ?_
      , unpaid_seal_scope := ?_
      , unpaid_offPayout_seals_open := ?_
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · intro ap hAp x hx hXId
      dsimp only [applyOffCycleRun] at hx; unfold sealEntries at hx; rw [List.mem_map] at hx
      rcases hx with ⟨y, hy, rfl⟩
      cases hC : List.contains _ y.id <;>
        simp only [hC, Bool.false_eq_true, ↓reduceIte] at hXId ⊢ <;>
        exact hInv.ap_after_match ap hAp y hy hXId
    · intro ap hAp hS hOn
      have hApNotIn : ap.emp ∉ emps := fun hIn => hNoPendEmp ap.emp hIn ⟨ap, hAp, rfl⟩
      have hOnW := (hHasOnEq ap.emp ap.beforePeriod).mp hOn
      apply hKeepOpenNotInCar ap.emp ap.beforePeriod _ (hInv.ap_before_unsealed_open ap hAp hS hOnW)
      intro t ht ⟨hTE, _⟩
      rcases hCarOpen t ht with ⟨_, _, _, _, hInE, _⟩
      exact hApNotIn (hTE ▸ hInE)
    · intro r₁ h₁ r₂ h₂ hK₁ hK₂ e hE₁ hE₂ hP
      rw [hRunsEq] at h₁ h₂
      rcases List.mem_cons.mp h₁ with rfl | hT₁
      · simp [newRun, offCycleNewRun] at hK₁
      · rcases List.mem_cons.mp h₂ with rfl | hT₂
        · simp [newRun, offCycleNewRun] at hK₂
        · exact hInv.onCycle_unique r₁ hT₁ r₂ hT₂ hK₁ hK₂ e hE₁ hE₂ hP
    · intro r hr e q s hNotOwn hNotCar
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · exact runLinesFor_offCycle_not_carried payDateOf w g p payDate emps carried offEids e q s hNotCar
      · exact hInv.run_lines_scope r hT e q s hNotOwn hNotCar
    · intro a ha
      dsimp only [applyOffCycleRun] at ha; unfold closeAmendments at ha; rw [List.mem_map] at ha
      rcases ha with ⟨x, hx, rfl⟩
      rcases hInv.amendments_source_valid x hx with ⟨r₀, hr₀, hK₀, hE₀, hP₀, hG₀, hSt₀⟩
      cases hCond : (x.carrier.isNone && carried.contains (x.emp, x.group, x.period)) with
      | true =>
        simp only [↓reduceIte]
        simp only [Bool.and_eq_true, List.contains_iff_mem] at hCond
        rcases hCarOpen _ hCond.2 with ⟨_, _, _, _, hInE, _⟩
        have hPaid₀ : r₀.state = .paid := by
          cases hS : r₀.state with
          | paid => rfl
          | unpaid => exact absurd ⟨r₀, hr₀, hS, hE₀⟩ (hNoUnpEmp x.emp hInE)
        exact ⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hK₀, hE₀, hP₀, hG₀, Or.inl hPaid₀⟩
      | false =>
        simp only [Bool.false_eq_true, ↓reduceIte]
        exact ⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hK₀, hE₀, hP₀, hG₀, hSt₀⟩
    · intro r hr t ht
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · rcases hCarOpen t ht with ⟨a, ha, _, hEqT, hInE, _⟩
        rcases hInv.amendments_source_valid a ha with ⟨r₀, hr₀, hK₀, hE₀, hP₀, hG₀, _⟩
        have hAE : a.emp = t.1 := congrArg Prod.fst hEqT
        have hAG : a.group = t.2.1 := congrArg (fun x => x.2.1) hEqT
        have hAP : a.period = t.2.2 := congrArg (fun x => x.2.2) hEqT
        have hPaid₀ : r₀.state = .paid := by
          cases hS : r₀.state with
          | paid => rfl
          | unpaid => exact absurd ⟨r₀, hr₀, hS, hE₀⟩ (hNoUnpEmp a.emp (hAE.symm ▸ hInE))
        exact ⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hK₀, hPaid₀, hAE ▸ hE₀, hP₀.trans hAP, hG₀.trans hAG⟩
      · rcases hInv.carried_is_paid_onCycle r hT t ht with ⟨r₀, hr₀, hK₀, hSt₀, hE₀, hP₀, hG₀⟩
        exact ⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hK₀, hSt₀, hE₀, hP₀, hG₀⟩
    · intro r hr hUnp t ht
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · rcases hCarOpen t ht with ⟨a, ha, hCar, hEqT, _, _⟩
        refine ⟨{ a with carrier := some w.nextRunId }, ?_, rfl,
                congrArg Prod.fst hEqT, congrArg (fun x => x.2.1) hEqT, congrArg (fun x => x.2.2) hEqT⟩
        dsimp only [applyOffCycleRun]; unfold closeAmendments
        apply List.mem_map.mpr; refine ⟨a, ha, ?_⟩
        have hCond : (a.carrier.isNone && carried.contains (a.emp, a.group, a.period)) = true := by
          simp only [Bool.and_eq_true, Option.isNone_iff_eq_none, List.contains_iff_mem]
          exact ⟨hCar, hEqT ▸ ht⟩
        simp only [hCond, ↓reduceIte]
      · rcases hInv.unpaid_carried_has_am r hT hUnp t ht with ⟨a, ha, hCar, hAE, hAG, hAP⟩
        refine ⟨a, ?_, hCar, hAE, hAG, hAP⟩
        dsimp only [applyOffCycleRun]; unfold closeAmendments
        apply List.mem_map.mpr; exact ⟨a, ha, by simp [hCar]⟩
    · intro r hr e hDef
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · simp [newRun, offCycleNewRun] at hDef
      · exact hInv.deferredFor_subset_onCycle r hT e hDef
    · intro r hr e q hObl
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · simp [newRun, offCycleNewRun] at hObl
      · exact hInv.obligations_valid r hT e q hObl
    · intro en hMem hAct hSeal hOn
      dsimp only [applyOffCycleRun] at hMem; unfold sealEntries at hMem; rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, rfl⟩
      cases hCont : allSealed.contains x.id with
      | true =>
        simp only [allSealed, carriedEids] at hCont
        simp only [hCont, ↓reduceIte] at hSeal; contradiction
      | false =>
        simp only [allSealed, carriedEids] at hCont
        simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
        have hOnW := (hHasOnEq x.emp x.period).mp hOn
        rcases hInv.unsealed_implies_open x hx hAct hSeal hOnW with ⟨a, ha, hCar, hAE, hAP⟩ | hPend
        · by_cases hCarHit : ∃ t ∈ carried, t.1 = x.emp ∧ t.2.2 = x.period
          · exfalso
            rcases hCarHit with ⟨t, ht, hTE, hTP⟩
            have hInCarEids : x.id ∈ (w.entries.filter fun en_1 =>
                en_1.active && en_1.runSeal.isNone &&
                carried.any fun t => t.1 == en_1.emp && t.2.2 == en_1.period).map (·.id) := by
              rw [List.mem_map]
              refine ⟨x, List.mem_filter.mpr ⟨hx, ?_⟩, rfl⟩
              simp only [Bool.and_eq_true, Option.isNone_iff_eq_none, List.any_eq_true, beq_iff_eq]
              exact ⟨⟨hAct, hSeal⟩, t, ht, hTE, hTP⟩
            have hT : (offEids ++ (w.entries.filter fun en_1 =>
                en_1.active && en_1.runSeal.isNone &&
                carried.any fun t => t.1 == en_1.emp && t.2.2 == en_1.period).map (·.id)).contains x.id = true :=
              List.contains_iff_mem.mpr (List.mem_append_right _ hInCarEids)
            rw [hCont] at hT; contradiction
          · left
            apply hKeepOpenNotInCar x.emp x.period (fun t ht hP => hCarHit ⟨t, ht, hP⟩)
            exact ⟨a, ha, hCar, hAE, hAP⟩
        · exact Or.inr hPend
    · intro r hr hUnp en hMem hSeal
      dsimp only [applyOffCycleRun] at hMem; unfold sealEntries at hMem; rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, rfl⟩
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · cases hCont : allSealed.contains x.id with
        | true =>
          simp only [allSealed, carriedEids] at hCont
          simp only [↓reduceIte]
          rcases hExcl with hCarNil | hOffNil
          · exact Or.inr (Or.inl ⟨rfl, hCarNil⟩)
          · rw [hOffNil, List.nil_append, List.contains_iff_mem, List.mem_map] at hCont
            rcases hCont with ⟨y, hyF, hyId⟩
            rw [List.mem_filter] at hyF
            have hYEq : y = x := nodup_map_inj hSafe.entryIds_nodup hyF.1 hx hyId
            subst hYEq
            have hP := hyF.2
            simp only [Bool.and_eq_true, List.any_eq_true, beq_iff_eq] at hP
            rcases hP.2 with ⟨t, ht, hTE, hTP⟩
            exact Or.inr (Or.inr ⟨t, ht, hTE, hTP⟩)
        | false =>
          simp only [allSealed, carriedEids] at hCont
          simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hSeal
          rcases hSafe.seals_valid x hx newRun.id hSeal with ⟨r₀, hr₀, hrId₀, _⟩
          exact absurd hrId₀ (Nat.ne_of_lt (hSafe.runIds_lt r₀ hr₀))
      · cases hCont : allSealed.contains x.id with
        | true =>
          simp only [allSealed, carriedEids] at hCont
          simp only [hCont, ↓reduceIte] at hSeal
          injection hSeal with hIdEq
          exact absurd hIdEq.symm (Nat.ne_of_lt (hSafe.runIds_lt r hT))
        | false =>
          simp only [allSealed, carriedEids] at hCont
          simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
          exact hInv.unpaid_seal_scope r hT hUnp x hx hSeal
    · intro r hr hUnp hK hCar en hMem hAct hSeal hOn
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · have hCarNil : carried = [] := hCar
        dsimp only [applyOffCycleRun] at hMem; unfold sealEntries at hMem; rw [List.mem_map] at hMem
        rcases hMem with ⟨x, hx, rfl⟩
        have hCarEidsNil : (w.entries.filter fun en =>
            en.active && en.runSeal.isNone &&
            carried.any fun t => t.1 == en.emp && t.2.2 == en.period).map (·.id) = [] := by
          simp [hCarNil]
        rw [hCarEidsNil, List.append_nil] at hAct hSeal hOn ⊢
        cases hCont : offEids.contains x.id with
        | true =>
          simp only [hCont, ↓reduceIte] at hAct hOn ⊢
          have hOnW := (hHasOnEq x.emp x.period).mp hOn
          rcases hOffValid x.id (List.contains_iff_mem.mp hCont) with ⟨y, hy, hyId, hyAct, hySeal, hyEmp⟩
          have hYEq : y = x := nodup_map_inj hSafe.entryIds_nodup hy hx hyId
          subst hYEq
          rcases hInv.unsealed_implies_open y hy hyAct hySeal hOnW with hO | ⟨ap, hAp, hApId⟩
          · exact hKeepOpenNotInCar y.emp y.period (by simp [hCarNil]) hO
          · exact absurd ⟨ap, hAp, (hApEmp ap hAp y hy hApId.symm).symm⟩ (hNoPendEmp y.emp hyEmp)
        | false =>
          simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hSeal
          rcases hSafe.seals_valid x hx newRun.id hSeal with ⟨r₀, hr₀, hrId₀, _⟩
          exact absurd hrId₀ (Nat.ne_of_lt (hSafe.runIds_lt r₀ hr₀))
      · dsimp only [applyOffCycleRun] at hMem; unfold sealEntries at hMem; rw [List.mem_map] at hMem
        rcases hMem with ⟨x, hx, rfl⟩
        cases hCont : allSealed.contains x.id with
        | true =>
          simp only [allSealed, carriedEids] at hCont
          simp only [hCont, ↓reduceIte] at hSeal
          injection hSeal with hIdEq
          exact absurd hIdEq.symm (Nat.ne_of_lt (hSafe.runIds_lt r hT))
        | false =>
          simp only [allSealed, carriedEids] at hCont
          simp only [hCont, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
          have hXEmpNotIn : x.emp ∉ emps := by
            intro hIn
            rcases hSafe.seals_valid x hx r.id hSeal with ⟨r', hr', hr'Id, hr'Emp⟩
            have hEqR : r' = r := nodup_map_inj hSafe.runIds_nodup hr' hT hr'Id
            subst hEqR
            exact hNoUnpEmp x.emp hIn ⟨r', hT, hUnp, hr'Emp⟩
          have hOnW := (hHasOnEq x.emp x.period).mp hOn
          apply hKeepOpenNotInCar x.emp x.period _
            (hInv.unpaid_offPayout_seals_open r hT hUnp hK hCar x hx hAct hSeal hOnW)
          intro t ht ⟨hTE, _⟩
          rcases hCarOpen t ht with ⟨_, _, _, _, hInE, _⟩
          exact hXEmpNotIn (hTE ▸ hInE)
    · intro e q hOn hNoOpen hNoDebt
      have hOnW := (hHasOnEq e q).mp hOn
      have hSettledEq : isRecoverySettled (applyOffCycleRun payDateOf w g p payDate emps carried offEids) e q = isRecoverySettled w e q := rfl
      rw [hSettledEq]
      rcases hExcl with hCarNil | hOffNil
      · have hNoOpenW : ¬ hasOpenAmendment w e q := fun hO =>
          hNoOpen (hKeepOpenNotInCar e q (by simp [hCarNil]) hO)
        have hNoDebtW : ¬ hasUnrecoveredDebt w e q := fun ⟨⟨r₀, hr₀, hO₀⟩, hNF⟩ =>
          hNoDebt ⟨⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hO₀⟩, hNF⟩
        rw [hDuePayoutNoOpen hCarNil e q hOnW hNoOpenW, hRunsEq, paidForPeriod_cons]
        subst hCarNil
        rw [runLinesFor_offCycle_payout_zero, Int.zero_add]
        exact hInv.conserves e q hOnW hNoOpenW hNoDebtW
      · rw [hDueCarrier hOffNil e q]
        subst hOffNil
        by_cases hHit : ∃ g', (e, g', q) ∈ carried
        · rcases hHit with ⟨g', hInC⟩
          rcases hCarOpen (e, g', q) hInC with ⟨a₀, ha₀, _, hEq₀, hInE, _⟩
          rw [hDueEmp e hInE q]
          apply offCycle_carried_telescopes payDateOf w g p payDate emps carried e g' q hNdCar hInC
          intro t ht hTE hTQ
          rcases hCarOpen t ht with ⟨a₁, ha₁, _, hEq₁, _, _⟩
          have hGrpEq : a₁.group = a₀.group :=
            hInv.openAm_unique_group a₁ ha₁ a₀ ha₀
              ((congrArg Prod.fst hEq₁).trans (hTE.trans (congrArg Prod.fst hEq₀).symm))
              ((congrArg (fun x => x.2.2) hEq₁).trans (hTQ.trans (congrArg (fun x => x.2.2) hEq₀).symm))
          cases t with
          | mk te tgq =>
            cases tgq with
            | mk tg tq =>
              dsimp only at hTE hTQ hEq₁
              have hG1 : a₁.group = tg := congrArg (fun x => x.2.1) hEq₁
              have hG0 : a₀.group = g' := congrArg (fun x => x.2.1) hEq₀
              subst hTE; subst hTQ
              rw [← hG1, hGrpEq, hG0]
        · have hNotIn : ∀ t ∈ carried, ¬ (t.1 = e ∧ t.2.2 = q) := fun t ht ⟨hTE, hTQ⟩ =>
            hHit ⟨t.2.1, by cases t with | mk a bc => cases bc with | mk b c => dsimp only at hTE hTQ; subst hTE; subst hTQ; exact ht⟩
          have hNoOpenW : ¬ hasOpenAmendment w e q := fun hO =>
            hNoOpen (hKeepOpenNotInCar e q hNotIn hO)
          have hNoDebtW : ¬ hasUnrecoveredDebt w e q := fun ⟨⟨r₀, hr₀, hO₀⟩, hNF⟩ =>
            hNoDebt ⟨⟨r₀, by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr₀, hO₀⟩, hNF⟩
          rw [hRunsEq, paidForPeriod_cons,
              runLinesFor_offCycle_not_carried payDateOf w g p payDate emps carried [] e q _ hNotIn, Int.zero_add]
          exact hInv.conserves e q hOnW hNoOpenW hNoDebtW
    · intro r hr e q hObl hNoCar hNoOpen
      rw [hRunsEq] at hr
      rcases List.mem_cons.mp hr with rfl | hT
      · simp [newRun, offCycleNewRun] at hObl
      · have hNoCarW : ∀ r' ∈ w.runs, ∀ t ∈ r'.carriedAmendments, ¬ (t.1 = e ∧ t.2.2 = q) :=
          fun r' hr' => hNoCar r' (by rw [hRunsEq]; exact List.mem_cons_of_mem _ hr')
        have hNotNewCar : ∀ t ∈ carried, ¬ (t.1 = e ∧ t.2.2 = q) :=
          hNoCar newRun (by rw [hRunsEq]; exact List.mem_cons_self)
        have hNoOpenW : ¬ hasOpenAmendment w e q := fun hO =>
          hNoOpen (hKeepOpenNotInCar e q hNotNewCar hO)
        have hOnW : hasOnCycle w e q := by
          rcases hInv.obligations_valid r hT e q hObl with ⟨hK, hE, hP⟩
          exact ⟨r, hT, hK, hE, hP⟩
        have hDueEq : duePeriod payDateOf (revertApprovals (applyOffCycleRun payDateOf w g p payDate emps carried offEids)) e q =
            duePeriod payDateOf (revertApprovals w) e q := by
          rcases hExcl with hCarNil | hOffNil
          · exact hDuePayoutNoOpen hCarNil e q hOnW hNoOpenW
          · exact hDueCarrier hOffNil e q
        rw [hDueEq, hRunsEq, paidForPeriod_cons,
            runLinesFor_offCycle_not_carried payDateOf w g p payDate emps carried offEids e q true hNotNewCar, Int.zero_add]
        exact hInv.debt_settles_exact r hT e q hObl hNoCarW hNoOpenW

  | @payRun payRid payR hRMem hRId hRUnp hNoEarlier =>
    have hOffIdsEq :
        ((w.runs.map fun x => if x.id == payRid then { x with state := .paid } else x).filter
          fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id) =
        (w.runs.filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id) := by
      rw [List.filter_map, List.map_map]
      have hF :
          List.filter ((fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty) ∘
            fun x => if x.id == payRid then { x with state := .paid } else x) w.runs =
          List.filter (fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty) w.runs := by
        apply List.filter_congr; intro x _; dsimp only [Function.comp_apply]; split <;> rfl
      rw [hF]; apply List.map_congr_left; intro x _; dsimp only [Function.comp_apply]; split <;> rfl
    have hHasOnEq : ∀ e q,
        hasOnCycle { w with runs := w.runs.map fun x => if x.id == payRid then { x with state := .paid } else x } e q ↔
        hasOnCycle w e q := by
      intro e q; constructor
      · intro ⟨r, hr, hK, hE, hP⟩
        dsimp only at hr; rw [List.mem_map] at hr; rcases hr with ⟨x, hx, rfl⟩
        cases hX : (x.id == payRid) <;> simp only [hX, Bool.false_eq_true, ↓reduceIte] at hK hE hP <;> exact ⟨x, hx, hK, hE, hP⟩
      · intro ⟨x, hx, hK, hE, hP⟩
        refine ⟨if x.id == payRid then { x with state := .paid } else x, List.mem_map.mpr ⟨x, hx, rfl⟩, ?_, ?_, ?_⟩ <;>
          (split <;> assumption)
    have hDueEq : ∀ e q,
        duePeriod payDateOf (revertApprovals { w with runs := w.runs.map fun x => if x.id == payRid then { x with state := .paid } else x }) e q =
        duePeriod payDateOf (revertApprovals w) e q := by
      intro e q; unfold duePeriod entriesDue revertApprovals; dsimp only; rw [hOffIdsEq]
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := hInv.ap_after_match
      , ap_before_unsealed_open := fun ap hAp hS hOn => hInv.ap_before_unsealed_open ap hAp hS ((hHasOnEq _ _).mp hOn)
      , onCycle_unique := ?_
      , run_lines_scope := ?_
      , amendments_source_valid := ?_
      , carried_is_paid_onCycle := ?_
      , unpaid_carried_has_am := ?_
      , deferredFor_subset_onCycle := ?_
      , obligations_valid := ?_
      , fulfilled_is_paid := ?_
      , unsealed_implies_open := fun en hM hA hS hOn => hInv.unsealed_implies_open en hM hA hS ((hHasOnEq _ _).mp hOn)
      , unpaid_seal_scope := ?_
      , unpaid_offPayout_seals_open := ?_
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · intro r₁ h₁ r₂ h₂ hK₁ hK₂ e hE₁ hE₂ hP
      dsimp only at h₁ h₂; rw [List.mem_map] at h₁ h₂
      rcases h₁ with ⟨x₁, hx₁, rfl⟩; rcases h₂ with ⟨x₂, hx₂, rfl⟩
      cases h1 : (x₁.id == payRid) <;> cases h2 : (x₂.id == payRid) <;>
        simp only [h1, h2, Bool.false_eq_true, ↓reduceIte] at hK₁ hK₂ hE₁ hE₂ hP ⊢ <;>
        exact hInv.onCycle_unique x₁ hx₁ x₂ hx₂ hK₁ hK₂ e hE₁ hE₂ hP
    · intro r hr e q s hNotOwn hNotCar
      dsimp only at hr; rw [List.mem_map] at hr; rcases hr with ⟨x, hx, rfl⟩
      cases hX : (x.id == payRid) <;> simp only [hX, Bool.false_eq_true, ↓reduceIte] at hNotOwn hNotCar ⊢ <;>
        exact hInv.run_lines_scope x hx e q s hNotOwn hNotCar
    · intro a ha
      rcases hInv.amendments_source_valid a ha with ⟨r, hr, hK, hE, hP, hG, hSt⟩
      refine ⟨if r.id == payRid then { r with state := .paid } else r, List.mem_map.mpr ⟨r, hr, rfl⟩, ?_, ?_, ?_, ?_, ?_⟩
      · split <;> exact hK
      · split <;> exact hE
      · split <;> exact hP
      · split <;> exact hG
      · split
        · exact Or.inl rfl
        · exact hSt
    · intro r hr t ht
      dsimp only at hr; rw [List.mem_map] at hr; rcases hr with ⟨x, hx, rfl⟩
      have htX : t ∈ x.carriedAmendments := by
        cases hX : (x.id == payRid) <;> simp only [hX, Bool.false_eq_true, ↓reduceIte] at ht <;> exact ht
      rcases hInv.carried_is_paid_onCycle x hx t htX with ⟨r₀, hr₀, hK₀, hSt₀, hE₀, hP₀, hG₀⟩
      refine ⟨if r₀.id == payRid then { r₀ with state := .paid } else r₀, List.mem_map.mpr ⟨r₀, hr₀, rfl⟩, ?_, ?_, ?_, ?_, ?_⟩ <;>
        (split <;> first | rfl | assumption)
    · intro r hr hUnp t ht
      dsimp only at hr; rw [List.mem_map] at hr; rcases hr with ⟨x, hx, rfl⟩
      cases hX : (x.id == payRid) with
      | true => simp [hX] at hUnp
      | false =>
        simp only [hX, Bool.false_eq_true, ↓reduceIte] at hUnp ht ⊢
        exact hInv.unpaid_carried_has_am x hx hUnp t ht
    · intro r hr e hDef
      dsimp only at hr; rw [List.mem_map] at hr; rcases hr with ⟨x, hx, rfl⟩
      cases hX : (x.id == payRid) <;> simp only [hX, Bool.false_eq_true, ↓reduceIte] at hDef ⊢ <;>
        exact hInv.deferredFor_subset_onCycle x hx e hDef
    · intro r hr e q hObl
      dsimp only at hr; rw [List.mem_map] at hr; rcases hr with ⟨x, hx, rfl⟩
      cases hX : (x.id == payRid) <;> simp only [hX, Bool.false_eq_true, ↓reduceIte] at hObl ⊢ <;>
        exact hInv.obligations_valid x hx e q hObl
    · intro e q hFul
      rcases hInv.fulfilled_is_paid e q hFul with ⟨r, hr, hK, hSt, hE, hP⟩
      refine ⟨if r.id == payRid then { r with state := .paid } else r, List.mem_map.mpr ⟨r, hr, rfl⟩, ?_, ?_, ?_, ?_⟩ <;>
        (split <;> first | rfl | assumption)
    · intro r hr hUnp en hM hS
      dsimp only at hr; rw [List.mem_map] at hr; rcases hr with ⟨x, hx, rfl⟩
      cases hX : (x.id == payRid) with
      | true => simp [hX] at hUnp
      | false =>
        simp only [hX, Bool.false_eq_true, ↓reduceIte] at hUnp hS ⊢
        exact hInv.unpaid_seal_scope x hx hUnp en hM hS
    · intro r hr hUnp hK hCar en hM hA hS hOn
      dsimp only at hr; rw [List.mem_map] at hr; rcases hr with ⟨x, hx, rfl⟩
      cases hX : (x.id == payRid) with
      | true => simp [hX] at hUnp
      | false =>
        simp only [hX, Bool.false_eq_true, ↓reduceIte] at hUnp hK hCar hS
        exact hInv.unpaid_offPayout_seals_open x hx hUnp hK hCar en hM hA hS ((hHasOnEq _ _).mp hOn)
    · intro e q hOn hNoOpen hNoDebt
      rw [hDueEq e q, paidForPeriod_pay_eq]
      have hNoDebtW : ¬ hasUnrecoveredDebt w e q := by
        intro ⟨⟨x, hx, hO⟩, hNF⟩
        apply hNoDebt
        refine ⟨⟨if x.id == payRid then { x with state := .paid } else x, List.mem_map.mpr ⟨x, hx, rfl⟩, ?_⟩, hNF⟩
        split <;> exact hO
      exact hInv.conserves e q ((hHasOnEq e q).mp hOn) hNoOpen hNoDebtW
    · intro r hr e q hObl hNoCar hNoOpen
      dsimp only at hr; rw [List.mem_map] at hr; rcases hr with ⟨x, hx, rfl⟩
      have hOblX : (e, q) ∈ x.recoveryObligations := by
        cases hX : (x.id == payRid) <;> simp only [hX, Bool.false_eq_true, ↓reduceIte] at hObl <;> exact hObl
      have hNoCarW : ∀ r' ∈ w.runs, ∀ t ∈ r'.carriedAmendments, ¬ (t.1 = e ∧ t.2.2 = q) := by
        intro r' hr' t ht
        apply hNoCar (if r'.id == payRid then { r' with state := .paid } else r') (List.mem_map.mpr ⟨r', hr', rfl⟩) t
        split <;> exact ht
      rw [hDueEq e q, paidForPeriod_pay_eq]
      exact hInv.debt_settles_exact x hx e q hOblX hNoCarW hNoOpen

  | @deleteUnpaidRun delRid delRun hRMem hRId hRUnp hNoLater =>
    have hAmPres : ∀ e q, hasOnCycle (applyDeleteUnpaidRun w delRun) e q →
        hasOpenAmendment w e q → hasOpenAmendment (applyDeleteUnpaidRun w delRun) e q := by
      intro e q hOn' ⟨a, ha, hCar, hAE, hAP⟩
      have hNotDrop : !(a.carrier.isNone && delRun.deferredFor.contains a.emp && a.group == delRun.group && a.period == delRun.period) = true := by
        cases hDrop : (a.carrier.isNone && delRun.deferredFor.contains a.emp && a.group == delRun.group && a.period == delRun.period) with
        | false => rfl
        | true =>
          exfalso
          simp only [Bool.and_eq_true, Option.isNone_iff_eq_none, List.contains_iff_mem, beq_iff_eq] at hDrop
          rcases hInv.deferredFor_subset_onCycle delRun hRMem a.emp hDrop.1.1.2 with ⟨hDK, hDE⟩
          rcases hOn' with ⟨r', hr', hK', hE', hP'⟩
          dsimp only [applyDeleteUnpaidRun] at hr'
          rw [List.mem_filter] at hr'
          have hEqId := hInv.onCycle_unique r' hr'.1 delRun hRMem hK' hDK e hE' (hAE ▸ hDE) (hP'.trans (hAP.symm.trans hDrop.2))
          have hNeId : r'.id ≠ delRun.id := by simpa using hr'.2
          exact hNeId hEqId
      refine ⟨a, ?_, hCar, hAE, hAP⟩
      dsimp only [applyDeleteUnpaidRun]; unfold reopenAmendmentsByRun
      apply List.mem_map.mpr
      exact ⟨a, List.mem_filter.mpr ⟨ha, hNotDrop⟩, by simp [hCar]⟩
    have hCarReopened : ∀ t ∈ delRun.carriedAmendments,
        hasOpenAmendment (applyDeleteUnpaidRun w delRun) t.1 t.2.2 := by
      intro t ht
      rcases hInv.unpaid_carried_has_am delRun hRMem hRUnp t ht with ⟨a, ha, hCar, hAE, hAG, hAP⟩
      refine ⟨{ a with carrier := none }, ?_, rfl, hAE, hAP⟩
      dsimp only [applyDeleteUnpaidRun]; unfold reopenAmendmentsByRun
      apply List.mem_map.mpr
      exact ⟨a, List.mem_filter.mpr ⟨ha, by simp [hCar]⟩, by simp [hCar]⟩
    have hDueEq : ∀ e q,
        hasOnCycle (applyDeleteUnpaidRun w delRun) e q →
        ¬ hasOpenAmendment (applyDeleteUnpaidRun w delRun) e q →
        duePeriod payDateOf (revertApprovals (applyDeleteUnpaidRun w delRun)) e q =
        duePeriod payDateOf (revertApprovals w) e q := by
      intro e q hOn' hNoOpen'
      have hNoOpenW : ¬ hasOpenAmendment w e q := fun h => hNoOpen' (hAmPres e q hOn' h)
      have hOnW : hasOnCycle w e q := by
        rcases hOn' with ⟨r', hr', hK', hE', hP'⟩
        exact ⟨r', (List.mem_filter.mp hr').1, hK', hE', hP'⟩
      unfold duePeriod entriesDue revertApprovals
      dsimp only [applyDeleteUnpaidRun]; congr 1
      unfold unsealByRun; rw [List.map_map]
      apply entriesDue_seal_change_irrelevant (w.runs.filter fun x => x.id != delRun.id) w.runs w.entries _ _ e q
      · intro x _
        dsimp only [Function.comp_apply]
        split
        · exact revertEntry_seal_preserves_fields w.approvals x none
        · exact ⟨rfl, rfl, rfl, rfl⟩
      · intro x hx hActG hEmpG hPerG
        dsimp only [Function.comp_apply]
        cases hS : (x.runSeal == some delRun.id) with
        | true =>
          have hXSeal : x.runSeal = some delRun.id := beq_iff_eq.mp hS
          simp only [↓reduceIte]
          unfold revertEntry
          cases hF : w.approvals.find? (fun ap => ap.entryId == x.id) with
          | some ap =>
            dsimp only
            have hApMem := List.mem_of_find?_eq_some hF
            cases hBS : ap.beforeSeal with
            | none => rfl
            | some rid =>
              dsimp only
              have hNeDel : rid ≠ delRun.id := fun hEq => hApNotUnp ap hApMem delRun hRMem hRUnp (hBS.trans (congrArg some hEq))
              have hMemEq : (((w.runs.filter fun r => r.id != delRun.id).filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)).contains rid =
                  ((w.runs.filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)).contains rid := by
                apply Bool.eq_iff_iff.mpr
                simp only [List.contains_iff_mem, List.mem_map, List.mem_filter, bne_iff_ne, ne_eq]
                constructor
                · intro ⟨r, ⟨⟨hr, _⟩, hP⟩, hId⟩; exact ⟨r, ⟨hr, hP⟩, hId⟩
                · intro ⟨r, ⟨hr, hP⟩, hId⟩; exact ⟨r, ⟨⟨hr, hId ▸ hNeDel⟩, hP⟩, hId⟩
              simp only [hMemEq]
          | none =>
            simp only [revertEntry, hF] at hActG hEmpG hPerG
            simp only [hXSeal]
            have hNotOffPayout : !((w.runs.filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)).contains delRun.id = true := by
              rw [Bool.not_eq_true']
              apply contains_eq_false_of_not_mem
              rw [List.mem_map]
              intro ⟨r, hr, hIdEq⟩
              rw [List.mem_filter] at hr
              have hREq : r = delRun := nodup_map_inj hSafe.runIds_nodup hr.1 hRMem hIdEq
              subst hREq
              have hP := hr.2
              simp only [Bool.and_eq_true, beq_iff_eq, List.isEmpty_iff] at hP
              have hOpenX := hInv.unpaid_offPayout_seals_open r hr.1 hRUnp hP.1 hP.2 x hx hActG hXSeal (hEmpG ▸ hPerG ▸ hOnW)
              exact hNoOpenW (hEmpG ▸ hPerG ▸ hOpenX)
            exact hNotOffPayout.symm
        | false =>
          simp only [Bool.false_eq_true, ↓reduceIte]
          cases hSealG : (revertEntry w.approvals x).runSeal with
          | none => rfl
          | some rid =>
            have hNeDel : rid ≠ delRun.id := by
              unfold revertEntry at hSealG
              cases hF : w.approvals.find? (fun ap => ap.entryId == x.id) with
              | none =>
                rw [hF] at hSealG
                intro hEq; rw [hSealG, hEq] at hS; simp at hS
              | some ap =>
                rw [hF] at hSealG
                intro hEq
                exact hApNotUnp ap (List.mem_of_find?_eq_some hF) delRun hRMem hRUnp (hSealG.trans (congrArg some hEq))
            have hMemEq : (((w.runs.filter fun r => r.id != delRun.id).filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)).contains rid =
                ((w.runs.filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)).contains rid := by
              apply Bool.eq_iff_iff.mpr
              simp only [List.contains_iff_mem, List.mem_map, List.mem_filter, bne_iff_ne, ne_eq]
              constructor
              · intro ⟨r, ⟨⟨hr, _⟩, hP⟩, hId⟩; exact ⟨r, ⟨hr, hP⟩, hId⟩
              · intro ⟨r, ⟨hr, hP⟩, hId⟩; exact ⟨r, ⟨⟨hr, hId ▸ hNeDel⟩, hP⟩, hId⟩
            simp only [hMemEq]
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := ?_
      , ap_before_unsealed_open := fun ap hAp hS hOn' =>
          have hOnW : hasOnCycle w ap.emp ap.beforePeriod :=
            let ⟨r, hr, hK, hE, hP⟩ := hOn'; ⟨r, (List.mem_filter.mp hr).1, hK, hE, hP⟩
          hAmPres ap.emp ap.beforePeriod hOn' (hInv.ap_before_unsealed_open ap hAp hS hOnW)
      , onCycle_unique := fun r₁ h₁ r₂ h₂ => hInv.onCycle_unique r₁ (List.mem_filter.mp h₁).1 r₂ (List.mem_filter.mp h₂).1
      , run_lines_scope := fun r hr => hInv.run_lines_scope r (List.mem_filter.mp hr).1
      , amendments_source_valid := ?_
      , carried_is_paid_onCycle := ?_
      , unpaid_carried_has_am := ?_
      , deferredFor_subset_onCycle := fun r hr => hInv.deferredFor_subset_onCycle r (List.mem_filter.mp hr).1
      , obligations_valid := fun r hr => hInv.obligations_valid r (List.mem_filter.mp hr).1
      , fulfilled_is_paid := ?_
      , unsealed_implies_open := ?_
      , unpaid_seal_scope := ?_
      , unpaid_offPayout_seals_open := ?_
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · intro ap hAp x hx hXId
      dsimp only [applyDeleteUnpaidRun] at hx; unfold unsealByRun at hx; rw [List.mem_map] at hx
      rcases hx with ⟨y, hy, rfl⟩
      cases hS : (y.runSeal == some delRun.id) <;>
        simp only [hS, Bool.false_eq_true, ↓reduceIte] at hXId ⊢ <;>
        exact hInv.ap_after_match ap hAp y hy hXId
    · intro a ha
      dsimp only [applyDeleteUnpaidRun] at ha; unfold reopenAmendmentsByRun at ha
      rw [List.mem_map] at ha; rcases ha with ⟨x, hxF, rfl⟩
      rw [List.mem_filter] at hxF
      rcases hInv.amendments_source_valid x hxF.1 with ⟨r₀, hr₀, hK₀, hE₀, hP₀, hG₀, hSt₀⟩
      have hNeDel : r₀.id ≠ delRun.id := by
        intro hEq
        have hREq : r₀ = delRun := nodup_map_inj hSafe.runIds_nodup hr₀ hRMem hEq
        subst hREq
        rcases hSt₀ with hPaid | ⟨hXCar, hXDef⟩
        · rw [hRUnp] at hPaid; contradiction
        · have hDrop : (x.carrier.isNone && r₀.deferredFor.contains x.emp && x.group == r₀.group && x.period == r₀.period) = true := by
            simp [hXCar, hXDef, hG₀, hP₀]
          have hKeep := hxF.2
          rw [hDrop] at hKeep; simp at hKeep
      refine ⟨r₀, List.mem_filter.mpr ⟨hr₀, by simp [hNeDel]⟩, ?_, ?_, ?_, ?_, ?_⟩
      · exact hK₀
      · split <;> exact hE₀
      · split <;> exact hP₀
      · split <;> exact hG₀
      · split
        · rcases hSt₀ with hPaid | ⟨hC, hD⟩
          · exact Or.inl hPaid
          · exact Or.inr ⟨rfl, hD⟩
        · exact hSt₀
    · intro r hr t ht
      dsimp only [applyDeleteUnpaidRun] at hr; rw [List.mem_filter] at hr
      rcases hInv.carried_is_paid_onCycle r hr.1 t ht with ⟨r₀, hr₀, hK₀, hSt₀, hE₀, hP₀, hG₀⟩
      have hNeDel : r₀.id ≠ delRun.id := by
        intro hEq
        have hREq : r₀ = delRun := nodup_map_inj hSafe.runIds_nodup hr₀ hRMem hEq
        subst hREq; rw [hRUnp] at hSt₀; contradiction
      exact ⟨r₀, List.mem_filter.mpr ⟨hr₀, by simp [hNeDel]⟩, hK₀, hSt₀, hE₀, hP₀, hG₀⟩
    · intro r hr hUnp t ht
      dsimp only [applyDeleteUnpaidRun] at hr; rw [List.mem_filter] at hr
      have hNeDel : r.id ≠ delRun.id := by simpa using hr.2
      rcases hInv.unpaid_carried_has_am r hr.1 hUnp t ht with ⟨a, ha, hCar, hAE, hAG, hAP⟩
      refine ⟨a, ?_, hCar, hAE, hAG, hAP⟩
      dsimp only [applyDeleteUnpaidRun]; unfold reopenAmendmentsByRun
      apply List.mem_map.mpr
      refine ⟨a, List.mem_filter.mpr ⟨ha, by simp [hCar]⟩, ?_⟩
      simp [hCar, hNeDel]
    · intro e q hFul
      rcases hInv.fulfilled_is_paid e q hFul with ⟨r, hr, hK, hSt, hE, hP⟩
      have hNeDel : r.id ≠ delRun.id := by
        intro hEq
        have hREq : r = delRun := nodup_map_inj hSafe.runIds_nodup hr hRMem hEq
        subst hREq; rw [hRUnp] at hSt; contradiction
      exact ⟨r, List.mem_filter.mpr ⟨hr, by simp [hNeDel]⟩, hK, hSt, hE, hP⟩
    · intro en hMem hAct hSeal hOn'
      dsimp only [applyDeleteUnpaidRun] at hMem; unfold unsealByRun at hMem; rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, rfl⟩
      have hOnW : hasOnCycle w x.emp x.period := by
        rcases hOn' with ⟨r', hr', hK', hE', hP'⟩
        cases hS : (x.runSeal == some delRun.id) <;>
          simp only [hS, Bool.false_eq_true, ↓reduceIte] at hE' hP' <;>
          exact ⟨r', (List.mem_filter.mp hr').1, hK', hE', hP'⟩
      cases hS : (x.runSeal == some delRun.id) with
      | true =>
        simp only [hS, ↓reduceIte] at hAct hOn' ⊢
        have hXSeal : x.runSeal = some delRun.id := beq_iff_eq.mp hS
        rcases hInv.unpaid_seal_scope delRun hRMem hRUnp x hx hXSeal with
            ⟨hDK, hDE, hDP⟩ | ⟨hDK, hDCar⟩ | ⟨t, ht, hTE, hTP⟩
        · exfalso
          rcases hOn' with ⟨r', hr', hK', hE', hP'⟩
          dsimp only [applyDeleteUnpaidRun] at hr'; rw [List.mem_filter] at hr'
          have hEqId := hInv.onCycle_unique r' hr'.1 delRun hRMem hK' hDK x.emp hE' hDE (hP'.trans hDP)
          have hNeId : r'.id ≠ delRun.id := by simpa using hr'.2
          exact hNeId hEqId
        · exact Or.inl (hAmPres x.emp x.period hOn'
            (hInv.unpaid_offPayout_seals_open delRun hRMem hRUnp hDK hDCar x hx hAct hXSeal hOnW))
        · exact Or.inl (hTE ▸ hTP ▸ hCarReopened t ht)
      | false =>
        simp only [hS, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn' ⊢
        rcases hInv.unsealed_implies_open x hx hAct hSeal hOnW with hO | hP
        · exact Or.inl (hAmPres x.emp x.period hOn' hO)
        · exact Or.inr hP
    · intro r hr hUnp en hMem hSeal
      dsimp only [applyDeleteUnpaidRun] at hr; rw [List.mem_filter] at hr
      dsimp only [applyDeleteUnpaidRun] at hMem; unfold unsealByRun at hMem; rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, rfl⟩
      cases hS : (x.runSeal == some delRun.id) with
      | true => simp [hS] at hSeal
      | false =>
        simp only [hS, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
        exact hInv.unpaid_seal_scope r hr.1 hUnp x hx hSeal
    · intro r hr hUnp hK hCar en hMem hAct hSeal hOn'
      dsimp only [applyDeleteUnpaidRun] at hr; rw [List.mem_filter] at hr
      dsimp only [applyDeleteUnpaidRun] at hMem; unfold unsealByRun at hMem; rw [List.mem_map] at hMem
      rcases hMem with ⟨x, hx, rfl⟩
      cases hS : (x.runSeal == some delRun.id) with
      | true => simp [hS] at hSeal
      | false =>
        simp only [hS, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn' ⊢
        have hOnW : hasOnCycle w x.emp x.period := by
          rcases hOn' with ⟨r', hr', hK', hE', hP'⟩
          exact ⟨r', (List.mem_filter.mp hr').1, hK', hE', hP'⟩
        exact hAmPres x.emp x.period hOn'
          (hInv.unpaid_offPayout_seals_open r hr.1 hUnp hK hCar x hx hAct hSeal hOnW)
    · intro e q hOn' hNoOpen' hNoDebt'
      have hNoOpenW : ¬ hasOpenAmendment w e q := fun h => hNoOpen' (hAmPres e q hOn' h)
      have hOnW : hasOnCycle w e q := by
        rcases hOn' with ⟨r', hr', hK', hE', hP'⟩
        exact ⟨r', (List.mem_filter.mp hr').1, hK', hE', hP'⟩
      have hNotDelOwn : ¬ (delRun.kind = .onCycle ∧ e ∈ delRun.employees ∧ delRun.period = q) := by
        intro ⟨hDK, hDE, hDP⟩
        rcases hOn' with ⟨r', hr', hK', hE', hP'⟩
        dsimp only [applyDeleteUnpaidRun] at hr'; rw [List.mem_filter] at hr'
        have hEqId := hInv.onCycle_unique r' hr'.1 delRun hRMem hK' hDK e hE' hDE (hP'.trans hDP.symm)
        have hNeId : r'.id ≠ delRun.id := by simpa using hr'.2
        exact hNeId hEqId
      have hNotDelCar : ∀ t ∈ delRun.carriedAmendments, ¬ (t.1 = e ∧ t.2.2 = q) := by
        intro t ht ⟨hTE, hTQ⟩
        exact hNoOpen' (hTE ▸ hTQ ▸ hCarReopened t ht)
      have hDelZero : ∀ s, runLinesFor delRun e q s = 0 := fun s =>
        hInv.run_lines_scope delRun hRMem e q s hNotDelOwn hNotDelCar
      have hNoDebtW : ¬ hasUnrecoveredDebt w e q := by
        intro ⟨⟨r₀, hr₀, hO₀⟩, hNF⟩
        by_cases hEq : r₀.id = delRun.id
        · have hREq : r₀ = delRun := nodup_map_inj hSafe.runIds_nodup hr₀ hRMem hEq
          subst hREq
          exact hNotDelOwn (hInv.obligations_valid r₀ hr₀ e q hO₀)
        · exact hNoDebt' ⟨⟨r₀, List.mem_filter.mpr ⟨hr₀, by simp [hEq]⟩, hO₀⟩, hNF⟩
      rw [hDueEq e q hOn' hNoOpen']
      dsimp only [applyDeleteUnpaidRun]
      rw [paidForPeriod_filter_zero]
      · exact hInv.conserves e q hOnW hNoOpenW hNoDebtW
      · intro r hr hDrop
        have hIdEq : r.id = delRun.id := by simpa using hDrop
        have hREq : r = delRun := nodup_map_inj hSafe.runIds_nodup hr hRMem hIdEq
        subst hREq
        exact hDelZero _
    · intro r hr e q hObl hNoCar' hNoOpen'
      dsimp only [applyDeleteUnpaidRun] at hr; rw [List.mem_filter] at hr
      have hOn' : hasOnCycle (applyDeleteUnpaidRun w delRun) e q := by
        rcases hInv.obligations_valid r hr.1 e q hObl with ⟨hK, hE, hP⟩
        exact ⟨r, List.mem_filter.mpr hr, hK, hE, hP⟩
      have hNoOpenW : ¬ hasOpenAmendment w e q := fun h => hNoOpen' (hAmPres e q hOn' h)
      have hNotDelCar : ∀ t ∈ delRun.carriedAmendments, ¬ (t.1 = e ∧ t.2.2 = q) := fun t ht ⟨hTE, hTQ⟩ =>
        hNoOpen' (hTE ▸ hTQ ▸ hCarReopened t ht)
      have hNotDelOwn : ¬ (delRun.kind = .onCycle ∧ e ∈ delRun.employees ∧ delRun.period = q) := by
        intro ⟨hDK, hDE, hDP⟩
        rcases hInv.obligations_valid r hr.1 e q hObl with ⟨hK, hE, hP⟩
        have hEqId := hInv.onCycle_unique r hr.1 delRun hRMem hK hDK e hE hDE (hP.trans hDP.symm)
        have hNeId : r.id ≠ delRun.id := by simpa using hr.2
        exact hNeId hEqId
      have hNoCarW : ∀ r' ∈ w.runs, ∀ t ∈ r'.carriedAmendments, ¬ (t.1 = e ∧ t.2.2 = q) := by
        intro r' hr' t ht
        by_cases hEq : r'.id = delRun.id
        · have hREq : r' = delRun := nodup_map_inj hSafe.runIds_nodup hr' hRMem hEq
          subst hREq
          exact hNotDelCar t ht
        · exact hNoCar' r' (List.mem_filter.mpr ⟨hr', by simp [hEq]⟩) t ht
      rw [hDueEq e q hOn' hNoOpen']
      dsimp only [applyDeleteUnpaidRun]
      rw [paidForPeriod_filter_zero]
      · exact hInv.debt_settles_exact r hr.1 e q hObl hNoCarW hNoOpenW
      · intro r' hr' hDrop
        have hIdEq : r'.id = delRun.id := by simpa using hDrop
        have hREq : r' = delRun := nodup_map_inj hSafe.runIds_nodup hr' hRMem hIdEq
        subst hREq
        exact hInv.run_lines_scope r' hr' e q true hNotDelOwn hNotDelCar

  | @submitApprovalMove eid en newP newD newA hMem hId hActive hNotHeldOld hNotHeldNew _ hNoPend =>
    have hRevEq : (revertApprovals (applySubmitApproval w en newP newD newA)).entries = (revertApprovals w).entries :=
      revertApprovals_entries_of_submit w en newP newD newA
        (fun x hx hEq => nodup_map_inj hSafe.entryIds_nodup hx hMem hEq)
        (fun ap hAp => hId ▸ hNoPend ap hAp)
    have hDueEq : ∀ e q,
        duePeriod payDateOf (revertApprovals (applySubmitApproval w en newP newD newA)) e q =
        duePeriod payDateOf (revertApprovals w) e q := by
      intro e q; unfold duePeriod entriesDue; rw [hRevEq]; rfl
    refine
      { safe := hSafe'
      , ap_ids_nodup := ?_
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := ?_
      , ap_before_unsealed_open := ?_
      , onCycle_unique := hInv.onCycle_unique
      , run_lines_scope := hInv.run_lines_scope
      , amendments_source_valid := hInv.amendments_source_valid
      , carried_is_paid_onCycle := hInv.carried_is_paid_onCycle
      , unpaid_carried_has_am := hInv.unpaid_carried_has_am
      , deferredFor_subset_onCycle := hInv.deferredFor_subset_onCycle
      , obligations_valid := hInv.obligations_valid
      , fulfilled_is_paid := hInv.fulfilled_is_paid
      , unsealed_implies_open := ?_
      , unpaid_seal_scope := ?_
      , unpaid_offPayout_seals_open := ?_
      , conserves := fun e q hOn hNoO hNoD => by rw [hDueEq e q]; exact hInv.conserves e q hOn hNoO hNoD
      , debt_settles_exact := fun r hr e q hObl hNC hNoO => by rw [hDueEq e q]; exact hInv.debt_settles_exact r hr e q hObl hNC hNoO }
    · dsimp only [applySubmitApproval]
      simp only [List.map_cons, List.nodup_cons]
      refine ⟨?_, hInv.ap_ids_nodup⟩
      intro hM; rw [List.mem_map] at hM; rcases hM with ⟨ap, hAp, hEq⟩
      exact hNoPend ap hAp (hEq.trans hId)
    · intro ap hAp x hx hXId
      dsimp only [applySubmitApproval] at hAp hx
      unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hAp with
      | head =>
        cases hY : (y.id == en.id) with
        | true => simp
        | false =>
          simp only [hY, Bool.false_eq_true, ↓reduceIte] at hXId
          have : (y.id == en.id) = true := beq_iff_eq.mpr hXId
          rw [hY] at this; contradiction
      | tail _ hT =>
        cases hY : (y.id == en.id) with
        | true =>
          simp only [hY, ↓reduceIte] at hXId
          exact absurd (hXId.symm.trans ((beq_iff_eq.mp hY).trans hId)) (hNoPend ap hT)
        | false =>
          simp only [hY, Bool.false_eq_true, ↓reduceIte] at hXId ⊢
          exact hInv.ap_after_match ap hT y hy hXId
    · intro ap hAp hS hOn
      dsimp only [applySubmitApproval] at hAp
      cases hAp with
      | head =>
        rcases hInv.unsealed_implies_open en hMem hActive hS hOn with hO | ⟨ap', hAp', hApId'⟩
        · exact hO
        · exact absurd (hApId'.trans hId) (hNoPend ap' hAp')
      | tail _ hT =>
        exact hInv.ap_before_unsealed_open ap hT hS hOn
    · intro x hx hAct hSeal hOn
      dsimp only [applySubmitApproval] at hx; unfold mapEntry at hx; rw [List.mem_map] at hx
      rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == en.id) with
      | true =>
        have hYEq : y = en := nodup_map_inj hSafe.entryIds_nodup hy hMem (beq_iff_eq.mp hY)
        subst hYEq; simp only [↓reduceIte]
        exact Or.inr ⟨_, List.mem_cons_self, rfl⟩
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
        rcases hInv.unsealed_implies_open y hy hAct hSeal hOn with hO | ⟨ap, hAp, hApId⟩
        · exact Or.inl hO
        · exact Or.inr ⟨ap, List.mem_cons_of_mem _ hAp, hApId⟩
    · intro r hr hUnp x hx hSeal
      dsimp only [applySubmitApproval] at hx; unfold mapEntry at hx; rw [List.mem_map] at hx
      rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == en.id) with
      | true => simp [hY] at hSeal
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
        exact hInv.unpaid_seal_scope r hr hUnp y hy hSeal
    · intro r hr hUnp hK hCar x hx hAct hSeal hOn
      dsimp only [applySubmitApproval] at hx; unfold mapEntry at hx; rw [List.mem_map] at hx
      rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == en.id) with
      | true => simp [hY] at hSeal
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
        exact hInv.unpaid_offPayout_seals_open r hr hUnp hK hCar y hy hAct hSeal hOn

  | @rejectApproval eid ap hApMem hApId =>
    let wNew : World :=
      { w with
        entries := mapEntry w.entries eid
          (fun x => { x with
            period := ap.beforePeriod
            date := ap.beforeDate
            amount := ap.beforeAmount
            runSeal := ap.beforeSeal })
        approvals := w.approvals.filter fun x => x.entryId != eid }
    have hRevEq : (revertApprovals wNew).entries = (revertApprovals w).entries :=
      revertApprovals_entries_of_reject w eid ap hApMem hApId hInv.ap_ids_nodup
    have hDueEq : ∀ e q, duePeriod payDateOf (revertApprovals wNew) e q = duePeriod payDateOf (revertApprovals w) e q := by
      intro e q; unfold duePeriod entriesDue; rw [hRevEq]; rfl
    refine
      { safe := hSafe'
      , ap_ids_nodup := nodup_filter_ap_ids w.approvals eid hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := ?_
      , ap_before_unsealed_open := fun ap' hAp' hS hOn =>
          hInv.ap_before_unsealed_open ap' (List.mem_filter.mp hAp').1 hS hOn
      , onCycle_unique := hInv.onCycle_unique
      , run_lines_scope := hInv.run_lines_scope
      , amendments_source_valid := hInv.amendments_source_valid
      , carried_is_paid_onCycle := hInv.carried_is_paid_onCycle
      , unpaid_carried_has_am := hInv.unpaid_carried_has_am
      , deferredFor_subset_onCycle := hInv.deferredFor_subset_onCycle
      , obligations_valid := hInv.obligations_valid
      , fulfilled_is_paid := hInv.fulfilled_is_paid
      , unsealed_implies_open := ?_
      , unpaid_seal_scope := ?_
      , unpaid_offPayout_seals_open := ?_
      , conserves := fun e q hOn hNoO hNoD => by rw [hDueEq e q]; exact hInv.conserves e q hOn hNoO hNoD
      , debt_settles_exact := fun r hr e q hObl hNC hNoO => by rw [hDueEq e q]; exact hInv.debt_settles_exact r hr e q hObl hNC hNoO }
    · intro ap' hAp' x hx hXId
      dsimp only at hAp' hx; rw [List.mem_filter] at hAp'
      unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) with
      | true =>
        simp only [hY, ↓reduceIte] at hXId
        have hNe : ap'.entryId ≠ eid := by simpa using hAp'.2
        exact absurd (hXId.symm.trans (beq_iff_eq.mp hY)) hNe
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hXId ⊢
        exact hInv.ap_after_match ap' hAp'.1 y hy hXId
    · intro x hx hAct hSeal hOn
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) with
      | true =>
        simp only [hY, ↓reduceIte] at hSeal hOn ⊢
        have hYId : y.id = eid := beq_iff_eq.mp hY
        have hYE : y.emp = ap.emp := hApEmp ap hApMem y hy (hYId.trans hApId.symm)
        exact Or.inl (hYE.symm ▸ hInv.ap_before_unsealed_open ap hApMem hSeal (hYE ▸ hOn))
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
        have hYNe : y.id ≠ eid := fun hEq => by simp [hEq] at hY
        rcases hInv.unsealed_implies_open y hy hAct hSeal hOn with hO | ⟨ap', hAp', hApId'⟩
        · exact Or.inl hO
        · exact Or.inr ⟨ap', List.mem_filter.mpr ⟨hAp', by simp [hApId', hYNe]⟩, hApId'⟩
    · intro r hr hUnp x hx hSeal
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) with
      | true =>
        simp only [hY, ↓reduceIte] at hSeal
        exact absurd hSeal (hApNotUnp ap hApMem r hr hUnp)
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hSeal ⊢
        exact hInv.unpaid_seal_scope r hr hUnp y hy hSeal
    · intro r hr hUnp hK hCar x hx hAct hSeal hOn
      dsimp only at hx; unfold mapEntry at hx; rw [List.mem_map] at hx; rcases hx with ⟨y, hy, rfl⟩
      cases hY : (y.id == eid) with
      | true =>
        simp only [hY, ↓reduceIte] at hSeal
        exact absurd hSeal (hApNotUnp ap hApMem r hr hUnp)
      | false =>
        simp only [hY, Bool.false_eq_true, ↓reduceIte] at hAct hSeal hOn ⊢
        exact hInv.unpaid_offPayout_seals_open r hr hUnp hK hCar y hy hAct hSeal hOn

  | @approveApproval eid ap hApMem hApId hNotHeldOld hNotHeldNew =>
    have hDueOther : ∀ e q, (ap.emp ≠ e ∨ (ap.beforePeriod ≠ q ∧ ap.afterPeriod ≠ q)) →
        duePeriod payDateOf (revertApprovals { w with approvals := w.approvals.filter fun x => x.entryId != eid, amendments := ensureAmendments w ap.emp [ap.beforePeriod, ap.afterPeriod] }) e q =
        duePeriod payDateOf (revertApprovals w) e q := by
      intro e q hDiff
      unfold duePeriod entriesDue revertApprovals; dsimp only; congr 1
      apply entriesDue_map_entry_irrelevant w.runs w.entries _ _ e q
      intro x hx hHit
      unfold revertEntry
      by_cases hXId : x.id = eid
      · exfalso
        have hNone : (w.approvals.filter fun a => a.entryId != eid).find? (fun a => a.entryId == x.id) = none := by
          apply find?_eq_none_of_forall; intro a ha; rw [List.mem_filter] at ha
          have hNe : a.entryId ≠ eid := by simpa using ha.2
          simp [hXId, hNe]
        have hSome : w.approvals.find? (fun a => a.entryId == x.id) = some ap :=
          find?_eq_some_of_nodup w.approvals (·.entryId) ap x.id hInv.ap_ids_nodup hApMem (hApId.trans hXId.symm)
        have hEmpEq := hApEmp ap hApMem x hx (hXId.trans hApId.symm)
        have hPerEq := hInv.ap_after_match ap hApMem x hx (hXId.trans hApId.symm)
        unfold revertEntry at hHit
        simp only [hNone, hSome] at hHit
        rcases hHit with ⟨hE, hP⟩ | ⟨hE, hP⟩ <;> rcases hDiff with hNE | ⟨hNP1, hNP2⟩
        · exact hNE (hEmpEq ▸ hE)
        · exact hNP2 (hPerEq ▸ hP)
        · exact hNE (hEmpEq ▸ hE)
        · exact hNP1 hP
      · rw [find?_filter_ne w.approvals (·.entryId) eid x.id (Ne.symm hXId)]
    refine
      { safe := hSafe'
      , ap_ids_nodup := nodup_filter_ap_ids w.approvals eid hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := fun ap' hAp' => hInv.ap_after_match ap' (List.mem_filter.mp hAp').1
      , ap_before_unsealed_open := fun ap' hAp' hS hOn =>
          ensureAmendments_preserves_open w ap.emp ap'.emp [ap.beforePeriod, ap.afterPeriod] ap'.beforePeriod
            (hInv.ap_before_unsealed_open ap' (List.mem_filter.mp hAp').1 hS hOn)
      , onCycle_unique := hInv.onCycle_unique
      , run_lines_scope := hInv.run_lines_scope
      , amendments_source_valid := ensureAmendments_preserves_source_valid w ap.emp [ap.beforePeriod, ap.afterPeriod] hInv.amendments_source_valid
      , carried_is_paid_onCycle := hInv.carried_is_paid_onCycle
      , unpaid_carried_has_am := fun r hr hUnp t ht =>
          let ⟨a, ha, hRest⟩ := hInv.unpaid_carried_has_am r hr hUnp t ht
          ⟨a, ensureAmendments_preserves_mem w ap.emp [ap.beforePeriod, ap.afterPeriod] a ha, hRest⟩
      , deferredFor_subset_onCycle := hInv.deferredFor_subset_onCycle
      , obligations_valid := hInv.obligations_valid
      , fulfilled_is_paid := hInv.fulfilled_is_paid
      , unsealed_implies_open := ?_
      , unpaid_seal_scope := hInv.unpaid_seal_scope
      , unpaid_offPayout_seals_open := fun r hr hUnp hK hCar en hM hA hS hOn =>
          ensureAmendments_preserves_open w ap.emp en.emp [ap.beforePeriod, ap.afterPeriod] en.period
            (hInv.unpaid_offPayout_seals_open r hr hUnp hK hCar en hM hA hS hOn)
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · intro x hx hAct hSeal hOn
      rcases hInv.unsealed_implies_open x hx hAct hSeal hOn with hO | ⟨ap', hAp', hApId'⟩
      · exact Or.inl (ensureAmendments_preserves_open w ap.emp x.emp [ap.beforePeriod, ap.afterPeriod] x.period hO)
      · by_cases hEqId : ap'.entryId = eid
        · have hEqAp : ap' = ap := nodup_map_inj hInv.ap_ids_nodup hAp' hApMem (hEqId.trans hApId.symm)
          subst hEqAp; left
          have hXE : x.emp = ap'.emp := hApEmp ap' hApMem x hx hApId'.symm
          have hXP : x.period = ap'.afterPeriod := hInv.ap_after_match ap' hApMem x hx hApId'.symm
          rw [hXE, hXP]
          exact ensureAmendments_covers w ap'.emp [ap'.beforePeriod, ap'.afterPeriod] ap'.afterPeriod (by simp)
            (paidOnCycle_of_onCycle_not_held w ap'.emp ap'.afterPeriod none (hXE ▸ hXP ▸ hOn) hNotHeldNew)
        · exact Or.inr ⟨ap', List.mem_filter.mpr ⟨hAp', by simp [hEqId]⟩, hApId'⟩
    · intro e q hOn hNoOpen hNoDebt
      have hNoOpenW : ¬ hasOpenAmendment w e q := fun hO =>
        hNoOpen (ensureAmendments_preserves_open w ap.emp e [ap.beforePeriod, ap.afterPeriod] q hO)
      have hDiff : ap.emp ≠ e ∨ (ap.beforePeriod ≠ q ∧ ap.afterPeriod ≠ q) := by
        by_cases hE : ap.emp = e
        · subst hE; right
          refine ⟨fun hB => ?_, fun hA => ?_⟩
          · subst hB
            exact hNoOpen (ensureAmendments_covers w ap.emp [ap.beforePeriod, ap.afterPeriod] ap.beforePeriod (by simp)
              (paidOnCycle_of_onCycle_not_held w ap.emp ap.beforePeriod ap.beforeSeal hOn hNotHeldOld))
          · subst hA
            exact hNoOpen (ensureAmendments_covers w ap.emp [ap.beforePeriod, ap.afterPeriod] ap.afterPeriod (by simp)
              (paidOnCycle_of_onCycle_not_held w ap.emp ap.afterPeriod none hOn hNotHeldNew))
        · exact Or.inl hE
      rw [hDueOther e q hDiff]
      exact hInv.conserves e q hOn hNoOpenW hNoDebt
    · intro r hr e q hObl hNoCar hNoOpen
      have hNoOpenW : ¬ hasOpenAmendment w e q := fun hO =>
        hNoOpen (ensureAmendments_preserves_open w ap.emp e [ap.beforePeriod, ap.afterPeriod] q hO)
      have hOn : hasOnCycle w e q := by
        rcases hInv.obligations_valid r hr e q hObl with ⟨hK, hE, hP⟩
        exact ⟨r, hr, hK, hE, hP⟩
      have hDiff : ap.emp ≠ e ∨ (ap.beforePeriod ≠ q ∧ ap.afterPeriod ≠ q) := by
        by_cases hE : ap.emp = e
        · subst hE; right
          refine ⟨fun hB => ?_, fun hA => ?_⟩
          · subst hB
            exact hNoOpen (ensureAmendments_covers w ap.emp [ap.beforePeriod, ap.afterPeriod] ap.beforePeriod (by simp)
              (paidOnCycle_of_onCycle_not_held w ap.emp ap.beforePeriod ap.beforeSeal hOn hNotHeldOld))
          · subst hA
            exact hNoOpen (ensureAmendments_covers w ap.emp [ap.beforePeriod, ap.afterPeriod] ap.afterPeriod (by simp)
              (paidOnCycle_of_onCycle_not_held w ap.emp ap.afterPeriod none hOn hNotHeldNew))
        · exact Or.inl hE
      rw [hDueOther e q hDiff]
      exact hInv.debt_settles_exact r hr e q hObl hNoCar hNoOpenW

  | @createTerms t signedP hFresh hActive hNoUnp =>
    have hTouched : ∀ q, hasOnCycle w t.emp q → t.effectiveFrom ≤ q →
        hasOpenAmendment { w with terms := t :: w.terms, amendments := ensureAmendments w t.emp (termsTouchedPeriods w t.emp t.effectiveFrom signedP) } t.emp q := by
      intro q ⟨r, hr, hK, hE, hP⟩ hEff
      have hSt : r.state = .paid := by
        cases hS : r.state with
        | paid => rfl
        | unpaid => exact absurd ⟨r, hr, hS, hE⟩ hNoUnp
      have hIn : q ∈ termsTouchedPeriods w t.emp t.effectiveFrom signedP := by
        unfold termsTouchedPeriods
        rw [List.mem_eraseDups, List.mem_map]
        refine ⟨r, List.mem_filter.mpr ⟨hr, ?_⟩, hP⟩
        simp only [Bool.and_eq_true, beq_iff_eq, List.contains_iff_mem, Bool.or_eq_true, decide_eq_true_eq]
        exact ⟨⟨⟨hK, hSt⟩, hE⟩, Or.inl (hP.symm ▸ hEff)⟩
      exact ensureAmendments_covers w t.emp _ q hIn ⟨r, hr, hK, hSt, hE, hP⟩
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := ?_
      , ap_after_match := hInv.ap_after_match
      , ap_before_unsealed_open := fun ap hAp hS hOn =>
          ensureAmendments_preserves_open w t.emp ap.emp _ ap.beforePeriod
            (hInv.ap_before_unsealed_open ap hAp hS hOn)
      , onCycle_unique := hInv.onCycle_unique
      , run_lines_scope := hInv.run_lines_scope
      , amendments_source_valid := ensureAmendments_preserves_source_valid w t.emp _ hInv.amendments_source_valid
      , carried_is_paid_onCycle := hInv.carried_is_paid_onCycle
      , unpaid_carried_has_am := fun r hr hUnp tr htr =>
          let ⟨a, ha, hRest⟩ := hInv.unpaid_carried_has_am r hr hUnp tr htr
          ⟨a, ensureAmendments_preserves_mem w t.emp _ a ha, hRest⟩
      , deferredFor_subset_onCycle := hInv.deferredFor_subset_onCycle
      , obligations_valid := hInv.obligations_valid
      , fulfilled_is_paid := hInv.fulfilled_is_paid
      , unsealed_implies_open := fun x hx hA hS hOn =>
          match hInv.unsealed_implies_open x hx hA hS hOn with
          | Or.inl hO => Or.inl (ensureAmendments_preserves_open w t.emp x.emp _ x.period hO)
          | Or.inr hP => Or.inr hP
      , unpaid_seal_scope := hInv.unpaid_seal_scope
      , unpaid_offPayout_seals_open := fun r hr hU hK hC x hx hA hS hOn =>
          ensureAmendments_preserves_open w t.emp x.emp _ x.period
            (hInv.unpaid_offPayout_seals_open r hr hU hK hC x hx hA hS hOn)
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · simp only [List.map_cons, List.nodup_cons]
      refine ⟨?_, hInv.terms_ids_nodup⟩
      intro hM; rw [List.mem_map] at hM; rcases hM with ⟨x, hx, hEq⟩
      exact hFresh x hx hEq
    · intro e q hOn hNoOpen hNoDebt
      have hNoOpenW : ¬ hasOpenAmendment w e q := fun hO =>
        hNoOpen (ensureAmendments_preserves_open w t.emp e _ q hO)
      have hIrr : t.emp ≠ e ∨ ¬ (t.effectiveFrom ≤ q) := by
        by_cases hE : t.emp = e
        · by_cases hEff : t.effectiveFrom ≤ q
          · exfalso; subst hE; exact hNoOpen (hTouched q hOn hEff)
          · exact Or.inr hEff
        · exact Or.inl hE
      have hDueEq : duePeriod payDateOf (revertApprovals { w with terms := t :: w.terms, amendments := ensureAmendments w t.emp (termsTouchedPeriods w t.emp t.effectiveFrom signedP) }) e q = duePeriod payDateOf (revertApprovals w) e q := by
        unfold duePeriod; congr 1; exact termsRateAsOf_cons_irrelevant w.terms t e q (payDateOf q) hIrr
      rw [hDueEq]
      exact hInv.conserves e q hOn hNoOpenW hNoDebt
    · intro r hr e q hObl hNoCar hNoOpen
      have hNoOpenW : ¬ hasOpenAmendment w e q := fun hO =>
        hNoOpen (ensureAmendments_preserves_open w t.emp e _ q hO)
      have hOn : hasOnCycle w e q := by
        rcases hInv.obligations_valid r hr e q hObl with ⟨hK, hE, hP⟩
        exact ⟨r, hr, hK, hE, hP⟩
      have hIrr : t.emp ≠ e ∨ ¬ (t.effectiveFrom ≤ q) := by
        by_cases hE : t.emp = e
        · by_cases hEff : t.effectiveFrom ≤ q
          · exfalso; subst hE; exact hNoOpen (hTouched q hOn hEff)
          · exact Or.inr hEff
        · exact Or.inl hE
      have hDueEq : duePeriod payDateOf (revertApprovals { w with terms := t :: w.terms, amendments := ensureAmendments w t.emp (termsTouchedPeriods w t.emp t.effectiveFrom signedP) }) e q = duePeriod payDateOf (revertApprovals w) e q := by
        unfold duePeriod; congr 1; exact termsRateAsOf_cons_irrelevant w.terms t e q (payDateOf q) hIrr
      rw [hDueEq]
      exact hInv.debt_settles_exact r hr e q hObl hNoCar hNoOpenW

  | @deleteTerms tid t signedP hTMem hTId hActive hNoUnp =>
    have hTouched : ∀ q, hasOnCycle w t.emp q → t.effectiveFrom ≤ q →
        hasOpenAmendment { w with terms := w.terms.map fun x => if x.id == tid then { x with active := false } else x
                                , amendments := ensureAmendments w t.emp (termsTouchedPeriods w t.emp t.effectiveFrom signedP) } t.emp q := by
      intro q ⟨r, hr, hK, hE, hP⟩ hEff
      have hSt : r.state = .paid := by
        cases hS : r.state with
        | paid => rfl
        | unpaid => exact absurd ⟨r, hr, hS, hE⟩ hNoUnp
      have hIn : q ∈ termsTouchedPeriods w t.emp t.effectiveFrom signedP := by
        unfold termsTouchedPeriods
        rw [List.mem_eraseDups, List.mem_map]
        refine ⟨r, List.mem_filter.mpr ⟨hr, ?_⟩, hP⟩
        simp only [Bool.and_eq_true, beq_iff_eq, List.contains_iff_mem, Bool.or_eq_true, decide_eq_true_eq]
        exact ⟨⟨⟨hK, hSt⟩, hE⟩, Or.inl (hP.symm ▸ hEff)⟩
      exact ensureAmendments_covers w t.emp _ q hIn ⟨r, hr, hK, hSt, hE, hP⟩
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := termsIds_nodup_of_deactivate w.terms tid hInv.terms_ids_nodup
      , ap_after_match := hInv.ap_after_match
      , ap_before_unsealed_open := fun ap hAp hS hOn =>
          ensureAmendments_preserves_open w t.emp ap.emp _ ap.beforePeriod
            (hInv.ap_before_unsealed_open ap hAp hS hOn)
      , onCycle_unique := hInv.onCycle_unique
      , run_lines_scope := hInv.run_lines_scope
      , amendments_source_valid := ensureAmendments_preserves_source_valid w t.emp _ hInv.amendments_source_valid
      , carried_is_paid_onCycle := hInv.carried_is_paid_onCycle
      , unpaid_carried_has_am := fun r hr hUnp tr htr =>
          let ⟨a, ha, hRest⟩ := hInv.unpaid_carried_has_am r hr hUnp tr htr
          ⟨a, ensureAmendments_preserves_mem w t.emp _ a ha, hRest⟩
      , deferredFor_subset_onCycle := hInv.deferredFor_subset_onCycle
      , obligations_valid := hInv.obligations_valid
      , fulfilled_is_paid := hInv.fulfilled_is_paid
      , unsealed_implies_open := fun x hx hA hS hOn =>
          match hInv.unsealed_implies_open x hx hA hS hOn with
          | Or.inl hO => Or.inl (ensureAmendments_preserves_open w t.emp x.emp _ x.period hO)
          | Or.inr hP => Or.inr hP
      , unpaid_seal_scope := hInv.unpaid_seal_scope
      , unpaid_offPayout_seals_open := fun r hr hU hK hC x hx hA hS hOn =>
          ensureAmendments_preserves_open w t.emp x.emp _ x.period
            (hInv.unpaid_offPayout_seals_open r hr hU hK hC x hx hA hS hOn)
      , conserves := ?_
      , debt_settles_exact := ?_ }
    · intro e q hOn hNoOpen hNoDebt
      have hNoOpenW : ¬ hasOpenAmendment w e q := fun hO =>
        hNoOpen (ensureAmendments_preserves_open w t.emp e _ q hO)
      have hIrr : ∀ x ∈ w.terms, x.id = tid → x.emp ≠ e ∨ ¬ (x.effectiveFrom ≤ q) := by
        intro x hx hXId
        have hXEq : x = t := nodup_map_inj hInv.terms_ids_nodup hx hTMem (hXId.trans hTId.symm)
        subst hXEq
        by_cases hE : x.emp = e
        · by_cases hEff : x.effectiveFrom ≤ q
          · exfalso; subst hE; exact hNoOpen (hTouched q hOn hEff)
          · exact Or.inr hEff
        · exact Or.inl hE
      have hDueEq : duePeriod payDateOf (revertApprovals { w with terms := w.terms.map fun x => if x.id == tid then { x with active := false } else x, amendments := ensureAmendments w t.emp (termsTouchedPeriods w t.emp t.effectiveFrom signedP) }) e q = duePeriod payDateOf (revertApprovals w) e q := by
        unfold duePeriod; congr 1; exact termsRateAsOf_deactivate_irrelevant w.terms tid e q (payDateOf q) hIrr
      rw [hDueEq]
      exact hInv.conserves e q hOn hNoOpenW hNoDebt
    · intro r hr e q hObl hNoCar hNoOpen
      have hNoOpenW : ¬ hasOpenAmendment w e q := fun hO =>
        hNoOpen (ensureAmendments_preserves_open w t.emp e _ q hO)
      have hOn : hasOnCycle w e q := by
        rcases hInv.obligations_valid r hr e q hObl with ⟨hK, hE, hP⟩
        exact ⟨r, hr, hK, hE, hP⟩
      have hIrr : ∀ x ∈ w.terms, x.id = tid → x.emp ≠ e ∨ ¬ (x.effectiveFrom ≤ q) := by
        intro x hx hXId
        have hXEq : x = t := nodup_map_inj hInv.terms_ids_nodup hx hTMem (hXId.trans hTId.symm)
        subst hXEq
        by_cases hE : x.emp = e
        · by_cases hEff : x.effectiveFrom ≤ q
          · exfalso; subst hE; exact hNoOpen (hTouched q hOn hEff)
          · exact Or.inr hEff
        · exact Or.inl hE
      have hDueEq : duePeriod payDateOf (revertApprovals { w with terms := w.terms.map fun x => if x.id == tid then { x with active := false } else x, amendments := ensureAmendments w t.emp (termsTouchedPeriods w t.emp t.effectiveFrom signedP) }) e q = duePeriod payDateOf (revertApprovals w) e q := by
        unfold duePeriod; congr 1; exact termsRateAsOf_deactivate_irrelevant w.terms tid e q (payDateOf q) hIrr
      rw [hDueEq]
      exact hInv.debt_settles_exact r hr e q hObl hNoCar hNoOpenW

  | @fulfillRecovery fe fp hObl hNotCar hNoUnp =>
    have hPaidF : hasPaidOnCycle w fe fp := by
      rcases hObl with ⟨r, hr, hO⟩
      rcases hInv.obligations_valid r hr fe fp hO with ⟨hK, hE, hP⟩
      cases hS : r.state with
      | paid => exact ⟨r, hr, hK, hS, hE, hP⟩
      | unpaid => exact absurd ⟨r, hr, hS, hE⟩ hNoUnp
    refine
      { safe := hSafe'
      , ap_ids_nodup := hInv.ap_ids_nodup
      , terms_ids_nodup := hInv.terms_ids_nodup
      , ap_after_match := hInv.ap_after_match
      , ap_before_unsealed_open := hInv.ap_before_unsealed_open
      , onCycle_unique := hInv.onCycle_unique
      , run_lines_scope := hInv.run_lines_scope
      , amendments_source_valid := hInv.amendments_source_valid
      , carried_is_paid_onCycle := hInv.carried_is_paid_onCycle
      , unpaid_carried_has_am := hInv.unpaid_carried_has_am
      , deferredFor_subset_onCycle := hInv.deferredFor_subset_onCycle
      , obligations_valid := hInv.obligations_valid
      , fulfilled_is_paid := fun e q hM => by
          cases hM with
          | head => exact hPaidF
          | tail _ hT => exact hInv.fulfilled_is_paid e q hT
      , unsealed_implies_open := hInv.unsealed_implies_open
      , unpaid_seal_scope := hInv.unpaid_seal_scope
      , unpaid_offPayout_seals_open := hInv.unpaid_offPayout_seals_open
      , conserves := ?_
      , debt_settles_exact := hInv.debt_settles_exact }
    intro e q hOn hNoOpen hNoDebt
    by_cases hEq : (e, q) = (fe, fp)
    · injection hEq with hE hQ
      subst hE; subst hQ
      rcases hObl with ⟨r, hr, hO⟩
      have hSettled : isRecoverySettled { w with fulfilledRecoveries := (e, q) :: w.fulfilledRecoveries } e q = true := by
        unfold isRecoverySettled; simp
      rw [hSettled]
      exact hInv.debt_settles_exact r hr e q hO hNotCar hNoOpen
    · have hSettledEq : isRecoverySettled { w with fulfilledRecoveries := (fe, fp) :: w.fulfilledRecoveries } e q =
          isRecoverySettled w e q := by
        unfold isRecoverySettled
        simp only [List.contains_cons]
        have hNe : ((e, q) == (fe, fp)) = false := by
          simp only [beq_eq_false_iff_ne]; exact hEq
        rw [hNe]; rfl
      have hNoDebtW : ¬ hasUnrecoveredDebt w e q := by
        intro ⟨⟨r, hr, hO⟩, hNF⟩
        apply hNoDebt
        refine ⟨⟨r, hr, hO⟩, ?_⟩
        intro hM
        cases hM with
        | head => exact hEq rfl
        | tail _ hT => exact hNF hT
      rw [hSettledEq]
      exact hInv.conserves e q hOn hNoOpen hNoDebtW

/-! ### 3. Master Global Conservation Theorem over ALL `Reachable` states -/

theorem reachable_conservationInv {payDateOf : Period → Date} {w : World}
    (hReach : Reachable payDateOf w) : ConservationInv payDateOf w := by
  induction hReach with
  | init => exact conservationInv_empty payDateOf
  | step _ hStep ih => exact conservationInv_step ih hStep

/-- **Master Global Conservation Theorem (`conservation_preserved`):**
    Across EVERY reachable state `w` of the 15-action HRMS state machine (any sequence of
    backdated entries, edits, date moves, deletes, approvals, contract-term updates/deletes,
    on-cycle runs, off-cycle runs, draft deletes, and recovery fulfillments), every settled
    paid period `(e, p)` satisfies exact conservation:

      `paidForPeriod w.runs e p (isRecoverySettled w e p) = duePeriod payDateOf w e p`

    Zero drift, zero double-payment, zero missed correction. -/
theorem conservation_preserved
    {payDateOf : Period → Date} {w : World}
    (hReach : Reachable payDateOf w)
    (e : EmpId) (p : Period)
    (hPaid : hasPaidOnCycle w e p)
    (hNoOpen : ¬ hasOpenAmendment w e p)
    (hNoPending : ¬ hasPendingApprovalAt w e p)
    (hNoDebt : ¬ hasUnrecoveredDebt w e p) :
    paidForPeriod w.runs e p (isRecoverySettled w e p) = duePeriod payDateOf w e p := by
  have hInv := reachable_conservationInv hReach
  have hEq := hInv.conserves e p (hasOnCycle_of_paid hPaid) hNoOpen hNoDebt
  have hRev : duePeriod payDateOf (revertApprovals w) e p = duePeriod payDateOf w e p := by
    unfold duePeriod; congr 1
    exact entriesDue_revertApprovals_eq w e p hInv.safe.2.2.2.1 hInv.ap_after_match hNoPending
  exact hEq.trans hRev

end Hrms
