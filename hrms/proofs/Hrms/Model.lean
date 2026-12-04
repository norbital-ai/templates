/-
  Hrms/Model.lean
  Formal domain model and pure calculation algebra for the Norbital HRMS
  payroll, sealing, amendment, back-pay, and recovery state machine.

  Maps directly to:
  - templates/hrms/src/data/model/payroll_run/service/engine.ts
  - templates/hrms/src/data/model/payroll_run/service/amended.ts
  - templates/hrms/src/data/model/payroll_run/service/amendments.ts
  - templates/hrms/src/data/model/payroll_run/service/history_slice.ts
  - templates/hrms/src/data/model/entry/service/entries.ts
  - templates/hrms/src/data/model/payroll_run/+model.ts
-/

namespace Hrms

abbrev EmpId := Nat
abbrev GroupId := Nat
abbrev RunId := Nat
abbrev EntryId := Nat
abbrev TermsId := Nat
abbrev Period := Nat
abbrev Date := Nat
abbrev TaxYear := Nat

inductive RunKind where
  | onCycle
  | offCycle
  deriving DecidableEq, Repr

inductive RunState where
  | unpaid
  | paid
  deriving DecidableEq, Repr

inductive EntryKind where
  | datedEntry
  | unpaidLeaveSlot
  | loanRepayment
  deriving DecidableEq, Repr

/-- Pay-group schedule abstraction: cycle coverage, attendance cutoff window, pay date, and tax year. -/
structure Schedule where
  periodFrom     : Period → Date
  periodTo       : Period → Date
  attendanceFrom : Period → Date
  attendanceTo   : Period → Date
  payDate        : Period → Date
  taxYear        : Period → TaxYear
  payDate_mono   : ∀ p₁ p₂, p₁ < p₂ → payDate p₁ < payDate p₂
  window_valid   : ∀ p, attendanceFrom p ≤ attendanceTo p ∧ periodFrom p ≤ periodTo p

/-- A dated payroll input (adhoc, claim, leave slot, loan repayment, roster delta). -/
structure Entry where
  id     : EntryId
  emp    : EmpId
  kind   : EntryKind
  period : Period         -- logical period owning the entry's date (cutoff-aware)
  date   : Date
  amount : Int            -- signed minor-unit impact (+ earning / - deduction)
  runSeal : Option RunId  -- mutable payroll_run_id
  active  : Bool          -- false when deleted
  deriving DecidableEq, Repr

/-- A dated contract_terms row with effective_from and signed_on (back-pay gate). -/
structure ContractTerms where
  id            : TermsId
  emp           : EmpId
  group         : GroupId
  effectiveFrom : Period
  signedOn      : Date
  rate          : Int
  active        : Bool
  deriving DecidableEq, Repr

/-- An amendment row (`pay_amendment`): open when `carrier = none`, closed when `carrier = some rid`. -/
structure Amendment where
  emp     : EmpId
  group   : GroupId
  period  : Period
  carrier : Option RunId
  deriving DecidableEq, Repr

/-- One posted payslip line tagged with the period it settles (`targetPeriod`). -/
structure PayslipLine where
  emp           : EmpId
  targetPeriod  : Period
  amount        : Int
  isRecovery    : Bool := false
  isBackPay     : Bool := false
  isOffCycleOwn : Bool := false
  deriving DecidableEq, Repr

/-- One payroll run (`payroll_run` + child `payslip` totals and seals). -/
structure Run where
  id                  : RunId
  runNumber           : Nat
  group               : GroupId
  period              : Period
  kind                : RunKind
  state               : RunState
  payDate             : Date
  employees           : List EmpId
  lines               : List PayslipLine
  netByEmp            : List (EmpId × Int)
  recoveryByEmp       : List (EmpId × Int)
  sealedEntries       : List EntryId
  carriedAmendments   : List (EmpId × GroupId × Period)
  deferredFor         : List EmpId
  recoveryObligations : List (EmpId × Period)
  deriving DecidableEq, Repr

/-- A pending employee approval request holding a provisional entry edit/move. -/
structure PendingApproval where
  entryId      : EntryId
  emp          : EmpId
  beforePeriod : Period
  beforeDate   : Date
  beforeAmount : Int
  beforeSeal   : Option RunId
  afterPeriod  : Period
  afterDate    : Date
  afterAmount  : Int
  deriving DecidableEq, Repr

/-- Complete payroll workspace state. -/
structure World where
  nextRunId           : RunId
  nextRunNumber       : Nat
  runs                : List Run
  entries             : List Entry
  terms               : List ContractTerms
  amendments          : List Amendment
  approvals           : List PendingApproval
  fulfilledRecoveries : List (EmpId × Period)
  leavers             : List (EmpId × Period)
  deriving DecidableEq, Repr

def World.empty : World :=
  { nextRunId := 1
  , nextRunNumber := 1
  , runs := []
  , entries := []
  , terms := []
  , amendments := []
  , approvals := []
  , fulfilledRecoveries := []
  , leavers := []
  }

/-! ### 1. Net-zero floor and `RECOVERY_CARRIED` algebra (`amended.ts`) -/

/-- Exact net-zero floor clamping: returns `(netPay, recoveryCarried)`. -/
def recoveryClamp (rawNet : Int) : Int × Int :=
  if rawNet < 0 then (0, -rawNet) else (rawNet, 0)

theorem recoveryClamp_net_nonneg (rawNet : Int) :
    (recoveryClamp rawNet).1 ≥ 0 := by
  unfold recoveryClamp
  split <;> omega

theorem recoveryClamp_recovery_nonneg (rawNet : Int) :
    (recoveryClamp rawNet).2 ≥ 0 := by
  unfold recoveryClamp
  split <;> omega

/-- Exact conservation identity of `RECOVERY_CARRIED`: `netPay - recoveryCarried = rawNet`. -/
theorem recoveryClamp_conserves (rawNet : Int) :
    (recoveryClamp rawNet).1 - (recoveryClamp rawNet).2 = rawNet := by
  unfold recoveryClamp
  split <;> omega

theorem recoveryClamp_positive_iff (rawNet : Int) :
    (recoveryClamp rawNet).2 > 0 ↔ rawNet < 0 := by
  unfold recoveryClamp
  split <;> omega

/-! ### 2. Mutable seal guard (`guardSeal` in `entries.ts`, R3) -/

/-- Models `guardSeal`: returns `true` iff a write touching `payroll_run_id` is admitted. -/
def guardSealAdmits
    (existingRunIds : List RunId)
    (touchesSeal : Bool)
    (mixesBusinessEdit : Bool)
    (targetSeal : Option RunId) : Bool :=
  if !touchesSeal then
    true
  else if mixesBusinessEdit then
    false
  else
    match targetSeal with
    | none => false
    | some rid => !(existingRunIds.contains rid)

theorem guardSeal_rejects_clear
    (existing : List RunId) (mix : Bool) :
    guardSealAdmits existing true mix none = false := by
  unfold guardSealAdmits
  cases mix <;> rfl

theorem guardSeal_rejects_existing_run
    (existing : List RunId) (rid : RunId) (h : existing.contains rid = true) (mix : Bool) :
    guardSealAdmits existing true mix (some rid) = false := by
  unfold guardSealAdmits
  cases mix with
  | true => rfl
  | false => simp only [Bool.not_true, Bool.false_eq_true, ↓reduceIte, h, Bool.not_true]

theorem guardSeal_rejects_mixed_edit
    (existing : List RunId) (target : Option RunId) :
    guardSealAdmits existing true true target = false := by
  unfold guardSealAdmits
  rfl

theorem guardSeal_admits_only_fresh_seal
    (existing : List RunId) (mix : Bool) (target : Option RunId)
    (h : guardSealAdmits existing true mix target = true) :
    mix = false ∧ ∃ rid, target = some rid ∧ existing.contains rid = false := by
  unfold guardSealAdmits at h
  cases mix with
  | true => simp at h
  | false =>
    cases target with
    | none => simp at h
    | some rid =>
      simp only [Bool.not_true, Bool.false_eq_true, ↓reduceIte, Bool.not_eq_true'] at h
      exact ⟨rfl, rid, rfl, h⟩

/-! ### 3. Pure pricing, remainder telescoping, and `run_number` ordering (`amended.ts`, R1) -/

/-- Sum of integer amounts in a list. -/
def sumInts : List Int → Int
  | [] => 0
  | x :: xs => x + sumInts xs

theorem sumInts_append (xs ys : List Int) :
    sumInts (xs ++ ys) = sumInts xs + sumInts ys := by
  induction xs with
  | nil => simp [sumInts]
  | cons x xs ih =>
    simp [sumInts, ih]
    omega

/-- Clean-slate amount due from active entries belonging to `(e, p)` (excluding entries sealed by
    standalone `OFF_CYCLE` payout runs, matching `history_slice.ts:486` `belongs`). -/
def entriesDue (w : World) (e : EmpId) (p : Period) : Int :=
  let offPayoutIds := (w.runs.filter fun r => r.kind == .offCycle && r.carriedAmendments.isEmpty).map (·.id)
  sumInts <|
    (w.entries.filter fun en =>
      en.active && en.emp == e && en.period == p &&
      match en.runSeal with
      | some rid => !offPayoutIds.contains rid
      | none => true
    ).map (·.amount)

/-- Base terms amount due for `(e, p)` as of `asOfPayDate` (only terms signed `<= asOfPayDate`). -/
def termsRateAsOf (terms : List ContractTerms) (e : EmpId) (p : Period) (asOf : Date) : Int :=
  match terms.filter (fun t => t.active && t.emp == e && t.effectiveFrom ≤ p && t.signedOn ≤ asOf) with
  | [] => 0
  | t :: ts =>
    (ts.foldl (fun best cur => if cur.effectiveFrom ≥ best.effectiveFrom then cur else best) t).rate

/-- Total clean-slate amount due for `(e, p)` at its own pay date `payDateOf p`. -/
def duePeriod (payDateOf : Period → Date) (w : World) (e : EmpId) (p : Period) : Int :=
  termsRateAsOf w.terms e p (payDateOf p) + entriesDue w e p

/-- Lines posted by a single run `r` targeting `(e, p)` (excluding settled recovery lines and
    standalone off-cycle own bonus lines, matching `amended.ts:1106-1111`). -/
def runLinesFor (r : Run) (e : EmpId) (p : Period) (settledRecovery : Bool) : Int :=
  sumInts <|
    (r.lines.filter fun l =>
      l.emp == e && l.targetPeriod == p && !l.isOffCycleOwn && !(settledRecovery && l.isRecovery)
    ).map (·.amount)

/-- Ordering predicate for `later` runs in `amended.ts` (R1 fix: `payDate` OR `runNumber`). -/
def isLaterRun (targetRun otherRun : Run) : Bool :=
  otherRun.id != targetRun.id &&
  (otherRun.payDate > targetRun.payDate || otherRun.runNumber > targetRun.runNumber)

/-- Early off-cycle run created after `targetRun` (`runNumber > targetRun.runNumber`) is ALWAYS included
    in `isLaterRun`, even when its `payDate < targetRun.payDate` (proves R1!). -/
theorem early_offcycle_is_later
    (targetRun offRun : Run)
    (hNe : offRun.id ≠ targetRun.id)
    (hNum : offRun.runNumber > targetRun.runNumber) :
    isLaterRun targetRun offRun = true := by
  unfold isLaterRun
  have h1 : (offRun.id != targetRun.id) = true := by simp [hNe]
  have h2 : decide (offRun.runNumber > targetRun.runNumber) = true := by simp [hNum]
  simp [h1, h2]

/-- Total amount already paid for `(e, p)` across all runs in `runs`. -/
def paidForPeriod (runs : List Run) (e : EmpId) (p : Period) (settledRecovery : Bool) : Int :=
  sumInts <| runs.map fun r => runLinesFor r e p settledRecovery

theorem paidForPeriod_append (rs₁ rs₂ : List Run) (e : EmpId) (p : Period) (s : Bool) :
    paidForPeriod (rs₁ ++ rs₂) e p s =
      paidForPeriod rs₁ e p s + paidForPeriod rs₂ e p s := by
  unfold paidForPeriod
  rw [List.map_append, sumInts_append]

theorem paidForPeriod_cons (r : Run) (rs : List Run) (e : EmpId) (p : Period) (s : Bool) :
    paidForPeriod (r :: rs) e p s = runLinesFor r e p s + paidForPeriod rs e p s := by
  rfl

/-- Exact amendment delta: `due - paid`. -/
def remainder (due paid : Int) : Int := due - paid

/-- Fundamental telescoping identity: adding a remainder line makes cumulative paid equal `due`. -/
theorem remainder_telescopes (due paid : Int) :
    paid + remainder due paid = due := by
  unfold remainder
  omega

/-- Arbitrary multi-step amendment sequence telescoping: regardless of intermediate edits/values
    `d₁, d₂, ..., dₙ`, the final remainder brings cumulative paid to the final `dₙ` with zero drift. -/
theorem multi_amendment_telescopes (targets : List Int) (initial : Int) :
    targets.foldl (fun acc d => acc + remainder d acc) initial =
      targets.getLastD initial := by
  induction targets generalizing initial with
  | nil => rfl
  | cons d ds ih =>
    rw [List.foldl_cons, remainder_telescopes]
    cases ds with
    | nil => rfl
    | cons d' ds' => exact ih d

/-! ### 4. Back-pay telescoping across pay-group transfers & tax years (`amended.ts`, R4 & R8) -/

/-- Back-pay delta for one prior period `p` between signing dates `since` and `atDate`. -/
def backPayDelta (terms : List ContractTerms) (e : EmpId) (p : Period) (since atDate : Date) : Int :=
  termsRateAsOf terms e p atDate - termsRateAsOf terms e p since

/-- Across ANY sequence of pay dates `d₀, d₁, ..., dₖ` (including across pay-group transfers and tax years),
    the initial earned amount at `d₀` plus every incremental `backPayDelta` telescopes EXACTLY to
    `termsRateAsOf terms e p dₖ`! -/
theorem backPay_telescopes
    (terms : List ContractTerms) (e : EmpId) (p : Period)
    (startDate : Date) (laterDates : List Date) :
    (laterDates.foldl
      (fun (st : Date × Int) d => (d, st.2 + backPayDelta terms e p st.1 d))
      (startDate, termsRateAsOf terms e p startDate)).2 =
      termsRateAsOf terms e p (laterDates.getLastD startDate) := by
  suffices ∀ (ds : List Date) (cur : Date),
      (ds.foldl
        (fun (st : Date × Int) d => (d, st.2 + backPayDelta terms e p st.1 d))
        (cur, termsRateAsOf terms e p cur)).2 =
        termsRateAsOf terms e p (ds.getLastD cur) by
    exact this laterDates startDate
  intro ds
  induction ds with
  | nil => intro cur; rfl
  | cons d ds ih =>
    intro cur
    simp only [List.foldl_cons, backPayDelta]
    have hEq : termsRateAsOf terms e p cur +
        (termsRateAsOf terms e p d - termsRateAsOf terms e p cur) =
        termsRateAsOf terms e p d := by omega
    rw [hEq]
    cases ds with
    | nil => rfl
    | cons d' ds' => exact ih d

/-! ### 5. Transitive carrier replay & zero double-pricing of leave slots (`amended.ts`, `history_slice.ts`) -/

/-- Replay one sequence of turns oldest-first, tracking `claimedLeaveDays` (`leftOut` for all later turns).
    Returns the list of `(turn, pricedSlotIds)` pairs. -/
def replayTurns
    (candidatesOf : Period → List EntryId)
    (turns : List Period)
    (claimed : List EntryId) : List (Period × List EntryId) × List EntryId :=
  match turns with
  | [] => ([], claimed)
  | p :: ps =>
    let priced := (candidatesOf p).filter fun id => !claimed.contains id
    let (rest, finalClaimed) := replayTurns candidatesOf ps (claimed ++ priced)
    ((p, priced) :: rest, finalClaimed)

/-- Helper: every ID already in `claimed` is never priced in any subsequent turn of `replayTurns`. -/
theorem replayTurns_disjoint_claimed
    (candidatesOf : Period → List EntryId)
    (turns : List Period)
    (claimed : List EntryId)
    (id : EntryId)
    (hClaimed : id ∈ claimed) :
    ∀ pair ∈ (replayTurns candidatesOf turns claimed).1, id ∉ pair.2 := by
  induction turns generalizing claimed with
  | nil =>
    intro pair hMem
    simp [replayTurns] at hMem
  | cons p ps ih =>
    intro pair hMem
    simp only [replayTurns] at hMem
    cases hMem with
    | head =>
      simp only [List.mem_filter, Bool.not_eq_true']
      intro ⟨_, hNot⟩
      have : claimed.contains id = true := List.contains_iff_mem.mpr hClaimed
      rw [this] at hNot
      contradiction
    | tail _ hTail =>
      apply ih (claimed ++ (candidatesOf p).filter fun x => !claimed.contains x)
      · exact List.mem_append_left _ hClaimed
      · exact hTail

/-- No leave slot is EVER priced by two distinct turns in `replayTurns` (proves carrier + carried replay
    with `claimedLeaveDays` can NEVER double-deduct a post-cutoff unpaid leave slot!). -/
theorem replayTurns_no_double_pricing
    (candidatesOf : Period → List EntryId)
    (turns : List Period)
    (claimed : List EntryId)
    (i j : Nat)
    (hi : i < (replayTurns candidatesOf turns claimed).1.length)
    (hj : j < (replayTurns candidatesOf turns claimed).1.length)
    (hij : i < j)
    (id : EntryId)
    (hInI : id ∈ ((replayTurns candidatesOf turns claimed).1[i]).2) :
    id ∉ ((replayTurns candidatesOf turns claimed).1[j]).2 := by
  induction turns generalizing claimed i j with
  | nil => simp [replayTurns] at hi
  | cons p ps ih =>
    simp only [replayTurns] at hi hj hInI ⊢
    cases i with
    | zero =>
      cases j with
      | zero => omega
      | succ j' =>
        simp only [List.getElem_cons_zero] at hInI
        simp only [List.getElem_cons_succ]
        have hMem : ((replayTurns candidatesOf ps
            (claimed ++ (candidatesOf p).filter fun x => !claimed.contains x)).1[j']'(by
              simp only [List.length_cons] at hj; omega)) ∈
            (replayTurns candidatesOf ps
              (claimed ++ (candidatesOf p).filter fun x => !claimed.contains x)).1 :=
          List.getElem_mem _
        exact replayTurns_disjoint_claimed candidatesOf ps
          (claimed ++ (candidatesOf p).filter fun x => !claimed.contains x)
          id (List.mem_append_right _ hInI) _ hMem
    | succ i' =>
      cases j with
      | zero => omega
      | succ j' =>
        simp only [List.getElem_cons_succ] at hInI ⊢
        simp only [List.length_cons] at hi hj
        exact ih _ i' j' (by omega) (by omega) (by omega) hInI

end Hrms
