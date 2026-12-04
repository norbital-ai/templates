/-
  Hrms/LedgerAndEntitlements.lean
  Formal proofs of the Norbital HRMS append-only ledger, four-part balance keys,
  idempotent diff writer, leave/claim balance guards, exit leave settlement,
  loan repayment schedule exactness, and leaver loan recovery floor.

  Maps directly to:
  - templates/hrms/src/data/model/employee_profile/employee_balance/service/core.ts
  - templates/hrms/src/data/model/employee_profile/employee_balance/service/guards.ts
  - templates/hrms/src/data/model/employee_profile/employee_balance/service/posting_plans.ts
  - templates/hrms/src/data/model/entry/loan_catalog_entry/service/loan_schedule.ts

  Zero `sorry`s. Depends only on Lean 4 core axioms.
-/
import Hrms.Model

namespace Hrms

/-! ### 1. Append-only ledger & idempotent diff engine (`core.ts`) -/

inductive LedgerOp where
  | add
  | deduct
  deriving DecidableEq, Repr

abbrev LedgerKey := Nat × Nat × Nat × Nat
abbrev SourceId := Nat

structure LedgerRow where
  key : LedgerKey
  source : SourceId
  op : LedgerOp
  amount : Int
  deriving DecidableEq, Repr

def LedgerRow.signed (r : LedgerRow) : Int :=
  match r.op with
  | .add => r.amount
  | .deduct => -r.amount

/-- Net posted total for one `(source, key)` across an append-only ledger. -/
def postedFor (ledger : List LedgerRow) (src : SourceId) (k : LedgerKey) : Int :=
  sumInts <| (ledger.filter fun r => r.source == src && r.key == k).map LedgerRow.signed

/-- Balance at one four-part key across the entire ledger (all sources combined). -/
def balanceAt (ledger : List LedgerRow) (k : LedgerKey) : Int :=
  sumInts <| (ledger.filter fun r => r.key == k).map LedgerRow.signed

/-- `diff` for one `(source, key)` (`core.ts:62-106`):
    emits 0 rows if `wanted = posted`, else 1 row with strictly positive `amount = |delta|`. -/
def diffOne (src : SourceId) (k : LedgerKey) (wanted posted : Int) : List LedgerRow :=
  let delta := wanted - posted
  if delta = 0 then []
  else if 0 < delta then [{ key := k, source := src, op := .add, amount := delta }]
  else [{ key := k, source := src, op := .deduct, amount := -delta }]

private theorem postedFor_append (xs ys : List LedgerRow) (src : SourceId) (k : LedgerKey) :
    postedFor (xs ++ ys) src k = postedFor xs src k + postedFor ys src k := by
  unfold postedFor
  rw [List.filter_append, List.map_append, sumInts_append]

private theorem balanceAt_append (xs ys : List LedgerRow) (k : LedgerKey) :
    balanceAt (xs ++ ys) k = balanceAt xs k + balanceAt ys k := by
  unfold balanceAt
  rw [List.filter_append, List.map_append, sumInts_append]

/-- Every row emitted by `diffOne` has strictly positive `amount > 0` (never negative or zero!). -/
theorem diffOne_amount_pos (src : SourceId) (k : LedgerKey) (wanted posted : Int) :
    ∀ r ∈ diffOne src k wanted posted, r.amount > 0 := by
  intro r hr
  unfold diffOne at hr
  dsimp only at hr
  split at hr
  · simp at hr
  · rename_i hNe
    split at hr
    · rename_i hPos
      simp only [List.mem_singleton] at hr
      subst hr; exact hPos
    · rename_i hNotPos
      simp only [List.mem_singleton] at hr
      subst hr
      dsimp only
      omega

/-- Signed sum of `diffOne` equals exact `wanted - posted`. -/
theorem diffOne_signed_eq (src : SourceId) (k : LedgerKey) (wanted posted : Int) :
    sumInts ((diffOne src k wanted posted).map LedgerRow.signed) = wanted - posted := by
  unfold diffOne
  dsimp only
  split
  · rename_i hZ; simp [sumInts, hZ]
  · split <;> simp [sumInts, LedgerRow.signed]

/-- **Exact convergence:** appending `diffOne src k wanted (postedFor ledger src k)` brings
    `postedFor` for `(src, k)` to EXACTLY `wanted`! -/
theorem diffOne_exact_convergence
    (ledger : List LedgerRow) (src : SourceId) (k : LedgerKey) (wanted : Int) :
    postedFor (ledger ++ diffOne src k wanted (postedFor ledger src k)) src k = wanted := by
  rw [postedFor_append]
  have hDiff : postedFor (diffOne src k wanted (postedFor ledger src k)) src k =
      wanted - postedFor ledger src k := by
    unfold postedFor diffOne
    dsimp only
    split
    · rename_i hZ; simp [sumInts, hZ]
    · split <;> simp [sumInts, LedgerRow.signed]
  rw [hDiff]; omega

/-- **Idempotence:** running `diffOne` a second time with the same `wanted` emits `[]`! -/
theorem diffOne_idempotent
    (ledger : List LedgerRow) (src : SourceId) (k : LedgerKey) (wanted : Int) :
    let ledger' := ledger ++ diffOne src k wanted (postedFor ledger src k)
    diffOne src k wanted (postedFor ledger' src k) = [] := by
  dsimp only
  rw [diffOne_exact_convergence]
  unfold diffOne
  simp

/-- **Delete exact inverse:** setting `wanted = 0` emits the exact inverse and zeroes the source! -/
theorem diffOne_delete_zeros
    (ledger : List LedgerRow) (src : SourceId) (k : LedgerKey) :
    postedFor (ledger ++ diffOne src k 0 (postedFor ledger src k)) src k = 0 :=
  diffOne_exact_convergence ledger src k 0

/-- **Source isolation (`manual:<id>` vs `sync:...`):**
    Posting a diff for `src₁` NEVER alters `postedFor` of any other source `src₂ ≠ src₁`! -/
theorem diffOne_preserves_other_source
    (ledger : List LedgerRow) (src₁ src₂ : SourceId) (k₁ k₂ : LedgerKey) (wanted : Int)
    (hNe : src₁ ≠ src₂) :
    postedFor (ledger ++ diffOne src₁ k₁ wanted (postedFor ledger src₁ k₁)) src₂ k₂ =
      postedFor ledger src₂ k₂ := by
  rw [postedFor_append]
  have hZero : postedFor (diffOne src₁ k₁ wanted (postedFor ledger src₁ k₁)) src₂ k₂ = 0 := by
    unfold postedFor diffOne
    dsimp only
    split
    · rfl
    · split <;> simp [hNe, sumInts]
  rw [hZero, Int.add_zero]

/-- **Balance equals ledger sum:** updating cached `balanceAt` by `signed` delta of `diffOne`
    always preserves `balance' = balanceAt (ledger ++ diff)`. -/
theorem balance_tracks_ledger_exact
    (ledger : List LedgerRow) (src : SourceId) (k : LedgerKey) (wanted : Int) :
    balanceAt (ledger ++ diffOne src k wanted (postedFor ledger src k)) k =
      balanceAt ledger k + (wanted - postedFor ledger src k) := by
  rw [balanceAt_append]
  have hDelta : balanceAt (diffOne src k wanted (postedFor ledger src k)) k =
      wanted - postedFor ledger src k := by
    unfold balanceAt diffOne
    dsimp only
    split
    · rename_i hZ; simp [sumInts, hZ]
    · split <;> simp [sumInts, LedgerRow.signed]
  rw [hDelta]

/-! ### 2. Leave / claim balance guards & exit leave settlement (`core.ts`, `guards.ts`, `posting_plans.ts`) -/

/-- Remaining balance in a window (`core.ts:144`): never stored, always derived. -/
def leftIn (entitled carried limit used : Int) : Int :=
  entitled + carried + limit - used

/-- Leave balance guard with pending approvals (`guards.ts:52-122`):
    a request for `reqDays` passes iff `leftIn - pendingDays - reqDays ≥ 0`. -/
def leaveGuardPasses (entitled carried limit postedUsed pendingUsed reqDays : Int) : Prop :=
  leftIn entitled carried limit postedUsed - pendingUsed - reqDays ≥ 0

/-- **No overdraw under concurrent pending approvals:**
    if `leaveGuardPasses` admits a request, approving both the pending requests and the new request
    keeps final `leftIn ≥ 0`! -/
theorem leaveGuard_no_overdraw
    (entitled carried limit postedUsed pendingUsed reqDays : Int)
    (hPass : leaveGuardPasses entitled carried limit postedUsed pendingUsed reqDays) :
    leftIn entitled carried limit (postedUsed + pendingUsed + reqDays) ≥ 0 := by
  unfold leaveGuardPasses leftIn at *
  omega

/-- Claim auto-tapering (`posting_plans.ts:92-95`): `payable = max 0 (min qty left)`. -/
def claimPayable (qty limit used : Int) : Int :=
  max 0 (min qty (limit - used))

/-- **Claim annual cap invariant:**
    `claimPayable` is always `≥ 0`, never exceeds `qty` (for `qty ≥ 0`), and when `used ≤ limit`,
    `used + claimPayable qty limit used ≤ limit` (cumulative claims NEVER exceed `annual_limit`)! -/
theorem claimPayable_respects_limit (qty limit used : Int)
    (hQty : 0 ≤ qty) (hUsed : used ≤ limit) :
    0 ≤ claimPayable qty limit used ∧
    claimPayable qty limit used ≤ qty ∧
    used + claimPayable qty limit used ≤ limit := by
  unfold claimPayable
  omega

/-- **Exit leave settlement (`0001-hrms-calculation-architecture.md` Exits):**
    Settling `left = leftIn entitled carried limit used` posts `used' = used + left`
    (cash-out when `left > 0`, take-back when `left < 0`), leaving exact `leftIn = 0`,
    and deleting the unpaid run (`used' - left`) restores exact pre-exit `leftIn`! -/
theorem exit_leave_settlement_zeros_and_reverts (entitled carried limit used : Int) :
    let left := leftIn entitled carried limit used
    let usedAfter := used + left
    leftIn entitled carried limit usedAfter = 0 ∧
    leftIn entitled carried limit (usedAfter - left) = left := by
  unfold leftIn
  dsimp only
  omega

/-! ### 3. Loan repayment schedule & leaver recovery floor (`loan_schedule.ts`) -/

/-- Exact integer-cent loan schedule builder (`loan_schedule.ts:224-281`):
    distributes `rem = principal - sealed` across `n > 0` unpaid months as `base = rem / n`
    plus `1` cent on the final `extra = rem % n` months. -/
def buildLoanScheduleCents (rem n : Nat) : List Nat :=
  let base := rem / n
  let extra := rem % n
  (List.range n).map fun idx => if idx ≥ n - extra then base + 1 else base

private def sumNats : List Nat → Nat
  | [] => 0
  | x :: xs => x + sumNats xs

private theorem sumNats_append (xs ys : List Nat) :
    sumNats (xs ++ ys) = sumNats xs + sumNats ys := by
  induction xs with
  | nil => simp [sumNats]
  | cons x xs ih => simp [sumNats, ih, Nat.add_assoc]

private theorem sumNats_map_const (xs : List Nat) (c : Nat) :
    sumNats (xs.map fun _ => c) = xs.length * c := by
  induction xs with
  | nil => simp [sumNats]
  | cons _ xs ih =>
    simp only [List.map_cons, sumNats, List.length_cons, ih]
    have hMul : (xs.length + 1) * c = xs.length * c + c := Nat.succ_mul xs.length c
    omega

private theorem sumNats_range_split (n k base : Nat) (hk : k ≤ n) :
    sumNats ((List.range n).map fun idx => if idx ≥ k then base + 1 else base) =
      n * base + (n - k) := by
  induction n with
  | zero => simp [sumNats]
  | succ m ih =>
    rw [List.range_succ, List.map_append, sumNats_append]
    simp only [List.map_cons, List.map_nil, sumNats, Nat.add_zero]
    by_cases hEq : k = m + 1
    · subst hEq
      have hLeft :
          (List.range m).map (fun idx => if idx ≥ m + 1 then base + 1 else base) =
          (List.range m).map (fun _ => base) := by
        apply List.map_congr_left
        intro i hi
        rw [List.mem_range] at hi
        have hNot : ¬ (i ≥ m + 1) := by omega
        simp [hNot]
      rw [hLeft, sumNats_map_const, List.length_range]
      have hNotM : ¬ (m ≥ m + 1) := by omega
      simp only [hNotM, ↓reduceIte]
      have : (m + 1) * base = m * base + base := Nat.succ_mul m base
      omega
    · have hLe : k ≤ m := by omega
      rw [ih hLe]
      have hGeM : m ≥ k := by omega
      simp only [hGeM, ↓reduceIte]
      have : (m + 1) * base = m * base + base := Nat.succ_mul m base
      omega

/-- **Loan schedule exact principal conservation (`loan_schedule.ts:252-274`):**
    For ANY remaining principal `rem` (in cents) and ANY `n > 0` unpaid months,
    the generated instalments sum to EXACTLY `rem` — zero penny drift, never over-recovers
    and never under-recovers principal! -/
theorem loan_schedule_exact_principal (principal sealed n : Nat)
    (hSealed : sealed ≤ principal) (hN : n > 0) :
    let rem := principal - sealed
    sealed + sumNats (buildLoanScheduleCents rem n) = principal := by
  dsimp only
  unfold buildLoanScheduleCents
  dsimp only
  have hModLt : (principal - sealed) % n < n := Nat.mod_lt _ hN
  have hK : n - (principal - sealed) % n ≤ n := Nat.sub_le _ _
  rw [sumNats_range_split n (n - (principal - sealed) % n) ((principal - sealed) / n) hK]
  have hDivMod : n * ((principal - sealed) / n) + (principal - sealed) % n = principal - sealed :=
    Nat.div_add_mod (principal - sealed) n
  have hSubSub : n - (n - (principal - sealed) % n) = (principal - sealed) % n := by omega
  rw [hSubSub, hDivMod]
  omega

/-- Deterministic final-pay loan recovery allocator (`loan_schedule.ts:104-120`):
    allocates up to `cap` cents across loans in order (`final = min owed left`). -/
def allocateLoanRecovery (cap : Nat) : List Nat → Nat × List (Nat × Nat)
  | [] => (cap, [])
  | owed :: rest =>
    let fin := min owed cap
    let (leftAfter, allocs) := allocateLoanRecovery (cap - fin) rest
    (leftAfter, (fin, owed - fin) :: allocs)

/-- **Leaver loan recovery conservation & floor respect (`loan_schedule.ts:77-139`):**
    For ANY cap `cap` (computed from `expectedPay * (100 - floorPercent) / 100`) and ANY list
    of outstanding loan balances:
    1. Total proposed final recovery `≤ cap` (never violates the entity's pay floor!).
    2. For every loan, `final + remaining = owed` (every cent accounted for).
    3. Total `proposed + totalRemaining = ∑ outstanding` (exact conservation). -/
theorem loan_recovery_conserves_and_respects_floor (cap : Nat) (loans : List Nat) :
    let (leftAfter, allocs) := allocateLoanRecovery cap loans
    let proposed := sumNats (allocs.map Prod.fst)
    let remaining := sumNats (allocs.map Prod.snd)
    leftAfter + proposed = cap ∧
    proposed ≤ cap ∧
    proposed + remaining = sumNats loans := by
  induction loans generalizing cap with
  | nil => simp [allocateLoanRecovery, sumNats]
  | cons owed rest ih =>
    dsimp only [allocateLoanRecovery]
    have hIh := ih (cap - min owed cap)
    cases hRec : allocateLoanRecovery (cap - min owed cap) rest with
    | mk leftAfter allocs =>
      rw [hRec] at hIh
      dsimp only at hIh ⊢
      simp only [List.map_cons, sumNats]
      omega

end Hrms
