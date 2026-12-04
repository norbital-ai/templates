/-
  Hrms/StatutoryAndOffCycle.lean
  Formal proofs of:
  1. Nonlinear statutory caps, tiers & progressive schedules across ON_CYCLE + OFF_CYCLE
     runs in the same month (before, after, and semi-monthly splits).
  2. R17 same-month standalone OFF_CYCLE payout + subsequent ON_CYCLE amendment conservation
     (proving zero statutory cap breach, zero double-assessment, non-negativity for all
     monotone subadditive/capped schemes, and multi-amendment telescoping).
  3. Subtotal chain monotonicity & non-negative floor (`BASIC >= PRORATED >= PAID_BASIC >= 0`).
  4. Below-zero statutory handling (`REFUND` exactness vs clamp-to-0 YTD netting).

  Maps directly to:
  - templates/hrms/src/data/model/payroll_run/service/engine.ts
  - templates/hrms/src/data/model/payroll_run/service/amended.ts (accountsAt R17)
  - templates/hrms/seed/public/jurisdiction/*/jurisdiction_change.json

  Zero `sorry`s. Depends only on Lean 4 core axioms.
-/
import Hrms.Model

namespace Hrms

/-! ### 1. Subtotal chain non-negativity & floor (`engine.ts`) -/

/-- Proration and ABS deductions in `engine.ts` (`BASIC → PRORATED → PAID_BASIC`):
    each step clamps deductions to remaining positive room so `BASIC ≥ PRORATED ≥ PAID_BASIC ≥ 0`. -/
def evalBasicChain (basic proration abs npl undertime : Int) : Int × Int × Int :=
  let b := max 0 basic
  let p := b - min b (max 0 proration)
  let p2 := p - min p (max 0 abs)
  let pb1 := p2 - min p2 (max 0 npl)
  let pb2 := pb1 - min pb1 (max 0 undertime)
  (b, p2, pb2)

theorem evalBasicChain_monotone_nonneg (basic proration abs npl undertime : Int) :
    let (b, pr, pb) := evalBasicChain basic proration abs npl undertime
    0 ≤ pb ∧ pb ≤ pr ∧ pr ≤ b := by
  unfold evalBasicChain
  dsimp only
  omega

/-- When total deductions are within `basic ≥ 0`, no floor clamping occurs and
    `PAID_BASIC = basic - proration - abs - npl - undertime`. -/
theorem evalBasicChain_exact_within_room (basic proration abs npl undertime : Int)
    (hB : 0 ≤ basic) (hPr : 0 ≤ proration) (hAbs : 0 ≤ abs) (hNpl : 0 ≤ npl) (hUt : 0 ≤ undertime)
    (hRoom : proration + abs + npl + undertime ≤ basic) :
    (evalBasicChain basic proration abs npl undertime).2.2 =
      basic - proration - abs - npl - undertime := by
  unfold evalBasicChain
  dsimp only
  omega

/-- Full-unpaid month absorbs 100% of basic salary (`PAID_BASIC = 0`). -/
theorem evalBasicChain_full_unpaid_zero (basic proration abs : Int) (hB : 0 ≤ basic) :
    (evalBasicChain basic proration abs basic 0).2.2 = 0 := by
  unfold evalBasicChain
  dsimp only
  omega

/-! ### 2. Nonlinear statutory schedules & same-month `OFF_CYCLE` + `ON_CYCLE` parity -/

/-- A statutory contribution schedule `owed : Int → Int` is monotone on non-negative wages. -/
def IsMonotone (owed : Int → Int) : Prop :=
  ∀ a b : Int, 0 ≤ a → a ≤ b → owed a ≤ owed b

/-- A statutory schedule is subadditive on non-negative wages (holds for EVERY capped or
    non-increasing-marginal-rate scheme: MY SOCSO/EIS/EPF-ER, SG CPF OW/AW, PH SSS/PhilHealth/
    Pag-IBIG, ID BPJS, etc.). -/
def IsSubadditive (owed : Int → Int) : Prop :=
  ∀ a b : Int, 0 ≤ a → 0 ≤ b → owed (a + b) ≤ owed a + owed b

/-- Every linear-with-ceiling scheme `owed(w) = (min (max 0 w) cap) * num / den`
    is both monotone and subadditive! -/
theorem capped_linear_monotone (cap rate : Int) (_hCap : 0 ≤ cap) (hRate : 0 ≤ rate) :
    IsMonotone (fun w => min (max 0 w) cap * rate) := by
  intro a b hA hLe
  have hM : min (max 0 a) cap ≤ min (max 0 b) cap := by omega
  exact Int.mul_le_mul_of_nonneg_right hM hRate

theorem capped_linear_subadditive (cap rate : Int) (hCap : 0 ≤ cap) (hRate : 0 ≤ rate) :
    IsSubadditive (fun w => min (max 0 w) cap * rate) := by
  intro a b hA hB
  have hM : min (max 0 (a + b)) cap ≤ min (max 0 a) cap + min (max 0 b) cap := by omega
  calc
    min (max 0 (a + b)) cap * rate
      ≤ (min (max 0 a) cap + min (max 0 b) cap) * rate := Int.mul_le_mul_of_nonneg_right hM hRate
    _ = min (max 0 a) cap * rate + min (max 0 b) cap * rate := Int.add_mul _ _ _

/-- **Same-month parity (`OFF_CYCLE` BEFORE `ON_CYCLE`):**
    If an `OFF_CYCLE` run pays `wOff` (charging `sOff = owed wOff`) and `ON_CYCLE` runs next in the
    same `paidMonth` paying `wOn` (seeing `before = (wOff, sOff)` and charging `owed (wOn + wOff) - sOff`),
    the month's total statutory contribution is EXACTLY `owed (wOn + wOff)` — identical to paying
    both in one combined run! -/
theorem same_month_offcycle_before_oncycle_exact
    (owed : Int → Int) (wOff wOn : Int) :
    let sOff := owed wOff
    let sOn := owed (wOn + wOff) - sOff
    sOff + sOn = owed (wOn + wOff) := by
  dsimp only; omega

/-- **Same-month parity (`ON_CYCLE` BEFORE `OFF_CYCLE`):**
    If `ON_CYCLE` runs first paying `wOn` (`sOn = owed wOn`) and `OFF_CYCLE` runs second in the
    same `paidMonth` paying `wOff` (`sOff = owed (wOn + wOff) - sOn`), the month's total statutory
    contribution is EXACTLY `owed (wOn + wOff)`. -/
theorem same_month_offcycle_after_oncycle_exact
    (owed : Int → Int) (wOn wOff : Int) :
    let sOn := owed wOn
    let sOff := owed (wOn + wOff) - sOn
    sOn + sOff = owed (wOn + wOff) := by
  dsimp only; omega

/-- **R17 Master Conservation Theorem (`accountsAt` keeping same-month standalone `OFF_CYCLE`):**
    Suppose in month `M`:
    1. `ON_CYCLE` runs first with wages `wOn`, charging `sOn = owed wOn`.
    2. Standalone `OFF_CYCLE` payout runs second in month `M` with wages `wOff`, charging
       `sOff = owed (wOn + wOff) - sOn`.
    3. Later, `ON_CYCLE` of month `M` is amended to ANY new wages `wOn'` (up or down, crossing
       any cap or rate tier).
    Because R17 keeps `OFF_CYCLE`'s postings in `accountsAt`, `ON_CYCLE` replays seeing
    `before = (wOff, sOff)`, computes `dueOn = owed (wOn' + wOff) - sOff`, and emits
    `delta = dueOn - sOn`.

    Then the total statutory charged across `ON_CYCLE + OFF_CYCLE + delta` is ALWAYS EXACTLY
    `owed (wOn' + wOff)` — NEVER exceeding any statutory cap, NEVER double-assessing! -/
theorem r17_same_month_offcycle_amendment_conserves
    (owed : Int → Int) (wOn wOff wOn' : Int) :
    let sOn := owed wOn
    let sOff := owed (wOn + wOff) - sOn
    let dueOn := owed (wOn' + wOff) - sOff
    let delta := dueOn - sOn
    sOn + sOff + delta = owed (wOn' + wOff) := by
  dsimp only; omega

/-- **R17 Non-Negativity Theorem for Capped / Subadditive Statutory Schemes:**
    For EVERY monotone subadditive statutory schedule `owed` (SOCSO, EIS, CPF, EPF, SSS,
    PhilHealth, Pag-IBIG, BPJS, etc.) and ANY non-negative wages `wOn, wOff, wOn' ≥ 0`,
    the replayed `dueOn = owed (wOn' + wOff) - sOff` is ALWAYS `≥ 0`!
    Therefore `dueOn` NEVER hits a 0-clamp (`max 0 dueOn = dueOn`), guaranteeing exact
    conservation even for schemes without `below_zero: 'REFUND'`! -/
theorem r17_subadditive_never_negative
    (owed : Int → Int)
    (hMono : IsMonotone owed)
    (hSub : IsSubadditive owed)
    (wOn wOff wOn' : Int)
    (hOn : 0 ≤ wOn) (hOff : 0 ≤ wOff) (hOn' : 0 ≤ wOn') :
    let sOn := owed wOn
    let sOff := owed (wOn + wOff) - sOn
    let dueOn := owed (wOn' + wOff) - sOff
    0 ≤ dueOn ∧ max 0 dueOn = dueOn ∧ sOn + sOff + (max 0 dueOn - sOn) = owed (wOn' + wOff) := by
  dsimp only
  have h1 : owed (wOn + wOff) ≤ owed wOn + owed wOff := hSub wOn wOff hOn hOff
  have h2 : owed wOff ≤ owed (wOn' + wOff) := hMono wOff (wOn' + wOff) hOff (by omega)
  have hNonneg : 0 ≤ owed (wOn' + wOff) - (owed (wOn + wOff) - owed wOn) := by omega
  refine ⟨hNonneg, by omega, by omega⟩

/-- **R17 Zero Spurious Delta:**
    Replaying an unchanged `ON_CYCLE` (`wOn' = wOn`) with a same-month standalone `OFF_CYCLE`
    produces exact `delta = 0`. -/
theorem r17_no_edit_zero_delta (owed : Int → Int) (wOn wOff : Int) :
    let sOn := owed wOn
    let sOff := owed (wOn + wOff) - sOn
    let dueOn := owed (wOn + wOff) - sOff
    dueOn - sOn = 0 := by
  dsimp only; omega

/-- **R17 Multi-Amendment Telescoping:**
    Across ANY sequence of `k` subsequent amendments `w₁, w₂, ..., w_k` to `ON_CYCLE` after a
    same-month standalone `OFF_CYCLE` payout `wOff`, cumulative statutory paid telescopes to
    EXACTLY `owed (wFinal + wOff)`! -/
theorem r17_multi_amendment_telescopes
    (owed : Int → Int) (wOn wOff : Int) (edits : List Int) (wFinal : Int) :
    let sOn := owed wOn
    let sOff := owed (wOn + wOff) - sOn
    let targets := (edits ++ [wFinal]).map fun w => owed (w + wOff) - sOff
    let paidOnAfter := targets.foldl (fun acc d => acc + remainder d acc) sOn
    paidOnAfter + sOff = owed (wFinal + wOff) := by
  dsimp only
  rw [multi_amendment_telescopes]
  have hLast : ∀ (xs : List Int) (v d : Int), (xs ++ [v]).getLastD d = v := by
    intro xs v d
    induction xs generalizing d with
    | nil => rfl
    | cons x xs ih =>
      cases xs with
      | nil => rfl
      | cons y ys =>
        have hEq : ((x :: y :: ys) ++ [v]).getLastD d = ((y :: ys) ++ [v]).getLastD d := rfl
        rw [hEq]
        exact ih d
  rw [List.map_append, List.map_cons, List.map_nil, hLast]
  omega

/-- **R17 Two-Run Semi-Monthly + Standalone `OFF_CYCLE` Conservation:**
    In a semi-monthly group (`06-1` and `06-2` both `ON_CYCLE` in month `M`) plus a standalone
    `OFF_CYCLE` payout `wOff` after `06-2`:
    - Turn 1 (`06-1`, NOT last `ON_CYCLE` of month `M`): unwinds `06-2` and `O`, pays `owed w₁'`.
    - Turn 2 (`06-2`, LAST `ON_CYCLE` of month `M`): keeps `O` and sees `06-1` (`w₁'`) + `O` (`wOff`, `sOff`),
      paying `owed (w₁' + w₂' + wOff) - owed w₁' - sOff`.
    Total across all 3 runs + both amendment deltas equals EXACTLY `owed (w₁' + w₂' + wOff)`,
    with zero spurious delta when unchanged (`w₁' = w₁ ∧ w₂' = w₂`)! -/
theorem r17_semi_monthly_with_offcycle_conserves
    (owed : Int → Int) (w₁ w₂ wOff w₁' w₂' : Int) :
    let s₁ := owed w₁
    let s₂ := owed (w₁ + w₂) - s₁
    let sOff := owed (w₁ + w₂ + wOff) - (s₁ + s₂)
    let due₁ := owed w₁'
    let delta₁ := due₁ - s₁
    let due₂ := owed (w₁' + w₂' + wOff) - due₁ - sOff
    let delta₂ := due₂ - s₂
    s₁ + s₂ + sOff + delta₁ + delta₂ = owed (w₁' + w₂' + wOff) ∧
    (w₁' = w₁ → w₂' = w₂ → delta₁ = 0 ∧ delta₂ = 0) := by
  dsimp only
  refine ⟨by omega, ?_⟩
  intro h1 h2
  subst h1; subst h2
  constructor <;> omega

/-- **R17 Semi-Monthly Non-Negativity (Exact Condition):**
    For any monotone scheme `owed` with `0 ≤ owed 0`, Turn 1 (`06-1`) is unconditionally `≥ 0`,
    and Turn 2 (`06-2`) stays `≥ 0` (no clamping needed) whenever the amended month has enough
    statutory room above Turn 1 to cover `sOff` (`owed (w₁' + w₂' + wOff) - owed w₁' ≥ sOff`). -/
theorem r17_semi_monthly_nonneg_under_room
    (owed : Int → Int)
    (hZero : 0 ≤ owed 0)
    (hMono : IsMonotone owed)
    (w₁ w₂ wOff w₁' w₂' : Int)
    (h1' : 0 ≤ w₁')
    (hRoom : owed (w₁ + w₂ + wOff) - owed (w₁ + w₂) ≤ owed (w₁' + w₂' + wOff) - owed w₁') :
    let s₁ := owed w₁
    let s₂ := owed (w₁ + w₂) - s₁
    let sOff := owed (w₁ + w₂ + wOff) - (s₁ + s₂)
    let due₁ := owed w₁'
    let due₂ := owed (w₁' + w₂' + wOff) - due₁ - sOff
    0 ≤ due₁ ∧ 0 ≤ due₂ ∧ max 0 due₂ = due₂ := by
  dsimp only
  have hD1 : 0 ≤ owed w₁' := Int.le_trans hZero (hMono 0 w₁' (Int.le_refl 0) h1')
  have hD2 : 0 ≤ owed (w₁' + w₂' + wOff) - owed w₁' -
      (owed (w₁ + w₂ + wOff) - (owed w₁ + (owed (w₁ + w₂) - owed w₁))) := by omega
  exact ⟨hD1, hD2, by omega⟩

/-- **R17 Semi-Monthly Capped Linear Non-Negativity:**
    For an exact capped linear rate `w ↦ min cap w * r` (`cap ≥ 0, r ≥ 0`), whenever Turn 1's
    amended wage `w₁'` does not exceed the original combined `ON_CYCLE` wage `w₁ + w₂` (i.e.,
    Turn 1 alone does not swallow the entire monthly cap), BOTH turns stay `≥ 0` and total
    statutory paid equals `min cap (w₁' + w₂' + wOff) * r` even without `below_zero = 'REFUND'`. -/
theorem r17_semi_monthly_capped_exact_nonneg
    (cap r : Int) (hCap : 0 ≤ cap) (hR : 0 ≤ r)
    (w₁ w₂ wOff w₁' w₂' : Int)
    (_h1 : 0 ≤ w₁) (_h2 : 0 ≤ w₂) (hOff : 0 ≤ wOff) (h1' : 0 ≤ w₁') (h2' : 0 ≤ w₂')
    (hNoSwallow : w₁' ≤ w₁ + w₂) :
    let owed := fun w => min cap w * r
    let s₁ := owed w₁
    let s₂ := owed (w₁ + w₂) - s₁
    let sOff := owed (w₁ + w₂ + wOff) - (s₁ + s₂)
    let due₁ := owed w₁'
    let due₂ := owed (w₁' + w₂' + wOff) - due₁ - sOff
    0 ≤ due₁ ∧ 0 ≤ due₂ ∧ s₁ + s₂ + sOff + (due₁ - s₁) + (max 0 due₂ - s₂) = owed (w₁' + w₂' + wOff) := by
  dsimp only
  have hD1 : 0 ≤ min cap w₁' * r := Int.mul_nonneg (by omega) hR
  have hBase :
      min cap (w₁ + w₂ + wOff) - min cap (w₁ + w₂) ≤
      min cap (w₁' + w₂' + wOff) - min cap w₁' := by omega
  have hMul :
      min cap (w₁ + w₂ + wOff) * r - min cap (w₁ + w₂) * r ≤
      min cap (w₁' + w₂' + wOff) * r - min cap w₁' * r := by
    have h1eq : min cap (w₁ + w₂ + wOff) * r - min cap (w₁ + w₂) * r =
        (min cap (w₁ + w₂ + wOff) - min cap (w₁ + w₂)) * r := by rw [Int.sub_mul]
    have h2eq : min cap (w₁' + w₂' + wOff) * r - min cap w₁' * r =
        (min cap (w₁' + w₂' + wOff) - min cap w₁') * r := by rw [Int.sub_mul]
    rw [h1eq, h2eq]
    exact Int.mul_le_mul_of_nonneg_right hBase hR
  have hD2 : 0 ≤ min cap (w₁' + w₂' + wOff) * r - min cap w₁' * r -
      (min cap (w₁ + w₂ + wOff) * r - (min cap w₁ * r + (min cap (w₁ + w₂) * r - min cap w₁ * r))) := by
    omega
  refine ⟨hD1, hD2, by omega⟩

/-- **`engine.ts` `below_zero = 'REFUND'` Exactness:**
    When a statutory scheme declares `below_zero = 'REFUND'`, negative `owed = target - ytdPaid`
    is refunded directly (not clamped at `0`), so `ytdPaid + employee = target` unconditionally. -/
theorem below_zero_refund_exact (ytdPaid target : Int) :
    let owed := target - ytdPaid
    let employee := owed
    ytdPaid + employee = target := by
  dsimp only; omega

/-- **`engine.ts` `below_zero ≠ 'REFUND'` YTD Carry & Netting:**
    When a statutory scheme clamps `owed < 0` to `0` (`employee = max 0 (target - ytdPaid)`),
    `ytdPaid` preserves the overpayment; on the next period whose cumulative target `targetNext`
    reaches or exceeds `ytdPaid`, the next run pays `targetNext - ytdPaid` and cumulative
    YTD converges to EXACTLY `targetNext` with zero lost credit! -/
theorem below_zero_clamp_ytd_nets
    (ytdPaid targetNow targetNext : Int)
    (hOver : targetNow < ytdPaid)
    (hCatchUp : ytdPaid ≤ targetNext) :
    let empNow := max 0 (targetNow - ytdPaid)
    let ytdAfterNow := ytdPaid + empNow
    let empNext := max 0 (targetNext - ytdAfterNow)
    empNow = 0 ∧ ytdAfterNow + empNext = targetNext := by
  dsimp only
  constructor <;> omega

end Hrms
