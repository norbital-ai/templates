/-
  Hrms/Transitions.lean
  Operational semantics and admission guards for the Norbital HRMS
  payroll, sealing, amendment, off-cycle, approval, and back-pay state machine.

  Maps directly to:
  - templates/hrms/src/data/model/payroll_run/+model.ts
  - templates/hrms/src/data/model/payroll_run/service/amendments.ts
  - templates/hrms/src/data/model/payroll_run/service/amended.ts
  - templates/hrms/src/data/model/entry/service/entries.ts
  - templates/hrms/src/data/model/entry/leave_catalog_entry/+model.ts
  - templates/hrms/src/data/model/employee_profile/employment/+model.ts
-/
import Hrms.Model

namespace Hrms

/-! ### 1. State predicates & guards -/

/-- Whether an `ON_CYCLE` run in `w` has already been marked `PAID` for `(e, p)`. -/
def hasPaidOnCycle (w : World) (e : EmpId) (p : Period) : Prop :=
  ∃ r ∈ w.runs, r.kind = .onCycle ∧ r.state = .paid ∧ e ∈ r.employees ∧ r.period = p

/-- Decidable check for whether a paid `ON_CYCLE` run exists for `(e, p)`, returning its group. -/
def paidOnCycleGroup (w : World) (e : EmpId) (p : Period) : Option GroupId :=
  (w.runs.find? fun r =>
    r.kind == .onCycle && r.state == .paid && r.employees.contains e && r.period == p).map (·.group)

/-- Whether an open `pay_amendment` currently exists for `(e, p)`. -/
def hasOpenAmendment (w : World) (e : EmpId) (p : Period) : Prop :=
  ∃ a ∈ w.amendments, a.carrier = none ∧ a.emp = e ∧ a.period = p

def hasOpenAmendmentBool (w : World) (e : EmpId) (p : Period) : Bool :=
  w.amendments.any fun a => a.carrier.isNone && a.emp == e && a.period == p

/-- Whether ANY unpaid run exists in pay group `g` (`ON_CYCLE` or `OFF_CYCLE` — R15 invariant!). -/
def hasUnpaidInGroup (w : World) (g : GroupId) : Prop :=
  ∃ r ∈ w.runs, r.group = g ∧ r.state = .unpaid

/-- Whether ANY unpaid run currently includes employee `e`. -/
def hasUnpaidForEmp (w : World) (e : EmpId) : Prop :=
  ∃ r ∈ w.runs, r.state = .unpaid ∧ e ∈ r.employees

/-- Whether an entry is held by an unpaid run (`amendments.ts` holding check — R7 + R13):
    any unpaid `OFF_CYCLE` run holds `e` regardless of period/date;
    an unpaid `ON_CYCLE` run holds `e` when `p ≤ r.period` or `runSeal == some r.id`. -/
def isHeldByUnpaid (w : World) (e : EmpId) (p : Period) (runSeal : Option RunId) : Prop :=
  ∃ r ∈ w.runs, r.state = .unpaid ∧ e ∈ r.employees ∧
    (r.kind = .offCycle ∨ runSeal = some r.id ∨ p ≤ r.period)

/-- Whether an entry is locked by a `PAID` `OFF_CYCLE` run (`amendments.ts` paidOffCycle check — R2). -/
def isLockedByPaidOffCycle (w : World) (runSeal : Option RunId) : Prop :=
  ∃ r ∈ w.runs, r.kind = .offCycle ∧ r.state = .paid ∧ runSeal = some r.id

/-- Whether a pending approval touches `(e, p)`. -/
def hasPendingApprovalAt (w : World) (e : EmpId) (p : Period) : Prop :=
  ∃ ap ∈ w.approvals, ap.emp = e ∧ (ap.beforePeriod = p ∨ ap.afterPeriod = p)

/-- Whether employee `e` has any pending approval at all (blocks `payroll_run.create`). -/
def hasAnyPendingApproval (w : World) (e : EmpId) : Prop :=
  ∃ ap ∈ w.approvals, ap.emp = e

/-- Whether `(e, p)` has an uncollected leaver recovery obligation. -/
def hasUnrecoveredDebt (w : World) (e : EmpId) (p : Period) : Prop :=
  (∃ r ∈ w.runs, (e, p) ∈ r.recoveryObligations) ∧ (e, p) ∉ w.fulfilledRecoveries

/-- Whether `(e, p)` has a fulfilled recovery obligation (suppresses `RECOVERY_CARRIED` in `paidForPeriod`). -/
def isRecoverySettled (w : World) (e : EmpId) (p : Period) : Bool :=
  w.fulfilledRecoveries.contains (e, p)

/-! ### 2. Pure state-update helpers -/

/-- Insert an open `pay_amendment` for `(e, p)` if `(e, p)` has a paid `ON_CYCLE` run and no open row yet. -/
def ensureAmendment (w : World) (e : EmpId) (p : Period) : List Amendment :=
  match paidOnCycleGroup w e p with
  | none => w.amendments
  | some g =>
    if hasOpenAmendmentBool w e p then
      w.amendments
    else
      { emp := e, group := g, period := p, carrier := none } :: w.amendments

/-- Insert open `pay_amendment`s for a list of periods (deduplicated). -/
def ensureAmendments (w : World) (e : EmpId) (ps : List Period) : List Amendment :=
  ps.foldl (fun ams p => ensureAmendment { w with amendments := ams } e p) w.amendments

/-- Update an entry by `id` in `entries`. -/
def mapEntry (entries : List Entry) (eid : EntryId) (f : Entry → Entry) : List Entry :=
  entries.map fun en => if en.id == eid then f en else en

/-- Stamp `runSeal := some rid` on a list of entry IDs. -/
def sealEntries (entries : List Entry) (eids : List EntryId) (rid : RunId) : List Entry :=
  entries.map fun en => if eids.contains en.id then { en with runSeal := some rid } else en

/-- Release `runSeal := none` on every entry sealed by `rid` (`on_delete: set_null`). -/
def unsealByRun (entries : List Entry) (rid : RunId) : List Entry :=
  entries.map fun en => if en.runSeal == some rid then { en with runSeal := none } else en

/-- Close open amendments carried by `rid`. -/
def closeAmendments (ams : List Amendment) (carried : List (EmpId × GroupId × Period)) (rid : RunId) :
    List Amendment :=
  ams.map fun a =>
    if a.carrier.isNone && carried.contains (a.emp, a.group, a.period) then
      { a with carrier := some rid }
    else
      a

/-- Reopen amendments carried by `rid` (`on_delete: set_null`). -/
def reopenAmendmentsByRun (ams : List Amendment) (rid : RunId) : List Amendment :=
  ams.map fun a => if a.carrier == some rid then { a with carrier := none } else a

/-- Compute amendment remainder lines for a set of carried `(emp, group, period)` triples. -/
def buildCarriedLines
    (payDateOf : Period → Date)
    (w : World)
    (carried : List (EmpId × GroupId × Period)) : List PayslipLine :=
  carried.map fun (e, _g, p) =>
    let settled := isRecoverySettled w e p
    let due := duePeriod payDateOf w e p
    let paid := paidForPeriod w.runs e p settled
    { emp := e, targetPeriod := p, amount := remainder due paid }

/-- Compute the own-period + carried lines, net clamp, deferred active amendments, and leaver recovery
    obligations for an `ON_CYCLE` run on `p` for a single employee `e`. -/
def priceEmployeeOnCycle
    (payDateOf : Period → Date)
    (w : World)
    (p : Period)
    (e : EmpId)
    (carriedPeriods : List Period) :
    List PayslipLine × Int × Int × Bool × Bool :=
  let ownAmt := duePeriod payDateOf w e p
  let ownLine : PayslipLine := { emp := e, targetPeriod := p, amount := ownAmt }
  let carriedLines : List PayslipLine :=
    carriedPeriods.map fun ap =>
      let settled := isRecoverySettled w e ap
      { emp := e
      , targetPeriod := ap
      , amount := remainder (duePeriod payDateOf w e ap) (paidForPeriod w.runs e ap settled)
      }
  let rawNet := ownAmt + sumInts (carriedLines.map (·.amount))
  let (netPay, recov) := recoveryClamp rawNet
  let recovLines : List PayslipLine :=
    if recov > 0 then [{ emp := e, targetPeriod := p, amount := recov, isRecovery := true }] else []
  let isLeaver := w.leavers.contains (e, p)
  let deferred := recov > 0 && !isLeaver
  let obligation := recov > 0 && isLeaver
  (ownLine :: (recovLines ++ carriedLines), netPay, recov, deferred, obligation)

/-- Pure state transformation for `createOnCycleRun`. -/
def applyOnCycleRun
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date) (emps : List EmpId) : World :=
  let rid := w.nextRunId
  let rnum := w.nextRunNumber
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
  let newRun : Run :=
    { id := rid
    , runNumber := rnum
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
  let closedAms := closeAmendments w.amendments carriedTriples rid
  let deferredAms : List Amendment :=
    deferredEmps.map fun e => { emp := e, group := g, period := p, carrier := none }
  { w with
    nextRunId := rid + 1
    nextRunNumber := rnum + 1
    runs := newRun :: w.runs
    entries := sealEntries w.entries sealedEids rid
    amendments := deferredAms ++ closedAms }

/-- Pure state transformation for `createOffCycleRun`. -/
def applyOffCycleRun
    (payDateOf : Period → Date) (w : World)
    (g : GroupId) (p : Period) (payDate : Date)
    (emps : List EmpId)
    (carried : List (EmpId × GroupId × Period))
    (offEids : List EntryId) : World :=
  let rid := w.nextRunId
  let rnum := w.nextRunNumber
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
  let allSealedEids := offEids ++ carriedEids
  let newRun : Run :=
    { id := rid
    , runNumber := rnum
    , group := g
    , period := p
    , kind := .offCycle
    , state := .unpaid
    , payDate := payDate
    , employees := emps
    , lines := carriedLines ++ ownLines
    , netByEmp := netList
    , recoveryByEmp := emps.map (·, 0)
    , sealedEntries := allSealedEids
    , carriedAmendments := carried
    , deferredFor := []
    , recoveryObligations := []
    }
  { w with
    nextRunId := rid + 1
    nextRunNumber := rnum + 1
    runs := newRun :: w.runs
    entries := sealEntries w.entries allSealedEids rid
    amendments := closeAmendments w.amendments carried rid }

/-- Pure state transformation for `deleteUnpaidRun`. -/
def applyDeleteUnpaidRun (w : World) (r : Run) : World :=
  let keptAms := w.amendments.filter fun a =>
    !(a.carrier.isNone && r.deferredFor.contains a.emp && a.group == r.group && a.period == r.period)
  { w with
    runs := w.runs.filter fun x => x.id != r.id
    entries := unsealByRun w.entries r.id
    amendments := reopenAmendmentsByRun keptAms r.id }

/-- Pure state transformation for `submitApprovalMove`. -/
def applySubmitApproval
    (w : World) (en : Entry) (newPeriod : Period) (newDate : Date) (newAmount : Int) : World :=
  let ap : PendingApproval :=
    { entryId := en.id
    , emp := en.emp
    , beforePeriod := en.period
    , beforeDate := en.date
    , beforeAmount := en.amount
    , beforeSeal := en.runSeal
    , afterPeriod := newPeriod
    , afterDate := newDate
    , afterAmount := newAmount
    }
  { w with
    entries := mapEntry w.entries en.id
      (fun x => { x with period := newPeriod, date := newDate, amount := newAmount, runSeal := none })
    approvals := ap :: w.approvals }

/-- Paid `ON_CYCLE` periods touched by creating or deleting a `contract_terms` row (`signedTouches`, R8). -/
def termsTouchedPeriods (w : World) (emp : EmpId) (effectiveFrom signedPeriod : Period) : List Period :=
  ((w.runs.filter fun r =>
    r.kind == .onCycle && r.state == .paid && r.employees.contains emp &&
    (r.period ≥ effectiveFrom || r.period == signedPeriod)
  ).map (·.period)).eraseDups

/-! ### 3. Actions and inductive transition relation `Step` -/

inductive Action where
  | createEntry (en : Entry)
  | editEntry (eid : EntryId) (newAmount : Int)
  | moveEntryDate (eid : EntryId) (newPeriod : Period) (newDate : Date)
  | deleteEntry (eid : EntryId)
  | tamperSeal (eid : EntryId) (mixesBusinessEdit : Bool) (targetSeal : Option RunId)
  | createOnCycleRun (g : GroupId) (p : Period) (payDate : Date) (emps : List EmpId)
  | createOffCycleRun
      (g : GroupId) (p : Period) (payDate : Date)
      (emps : List EmpId)
      (carried : List (EmpId × GroupId × Period))
      (offEntryIds : List EntryId)
  | payRun (rid : RunId)
  | deleteUnpaidRun (rid : RunId)
  | submitApprovalMove (eid : EntryId) (newPeriod : Period) (newDate : Date) (newAmount : Int)
  | rejectApproval (eid : EntryId)
  | approveApproval (eid : EntryId)
  | createTerms (t : ContractTerms) (signedPeriod : Period)
  | deleteTerms (tid : TermsId) (signedPeriod : Period)
  | fulfillRecovery (e : EmpId) (p : Period)
  deriving DecidableEq, Repr

/-- Small-step transition relation `Step payDateOf w act w'` faithfully modeling every HRMS guard
    (including R1–R15). -/
inductive Step (payDateOf : Period → Date) : World → Action → World → Prop where
  | createEntry {w : World} {en : Entry}
      (hFresh : ∀ x ∈ w.entries, x.id ≠ en.id)
      (hActive : en.active = true)
      (hUnsealed : en.runSeal = none)
      (hNotHeld : ¬ isHeldByUnpaid w en.emp en.period none)
      (hNoPending : ¬ hasPendingApprovalAt w en.emp en.period) :
      Step payDateOf w (.createEntry en)
        { w with
          entries := en :: w.entries
          amendments := ensureAmendment w en.emp en.period }

  | editEntry {w : World} {eid : EntryId} {en : Entry} {newAmount : Int}
      (hMem : en ∈ w.entries)
      (hId : en.id = eid)
      (hActive : en.active = true)
      (hNotHeld : ¬ isHeldByUnpaid w en.emp en.period en.runSeal)
      (hNotOffLocked : ¬ isLockedByPaidOffCycle w en.runSeal)
      (hNoPending : ∀ ap ∈ w.approvals, ap.entryId ≠ eid) :
      Step payDateOf w (.editEntry eid newAmount)
        { w with
          entries := mapEntry w.entries eid (fun x => { x with amount := newAmount })
          amendments := ensureAmendment w en.emp en.period }

  | moveEntryDate {w : World} {eid : EntryId} {en : Entry} {newPeriod : Period} {newDate : Date}
      (hMem : en ∈ w.entries)
      (hId : en.id = eid)
      (hActive : en.active = true)
      (hNotHeldOld : ¬ isHeldByUnpaid w en.emp en.period en.runSeal)
      (hNotHeldNew : ¬ isHeldByUnpaid w en.emp newPeriod none)
      (hNotOffLocked : ¬ isLockedByPaidOffCycle w en.runSeal)
      (hNoPending : ∀ ap ∈ w.approvals, ap.entryId ≠ eid) :
      Step payDateOf w (.moveEntryDate eid newPeriod newDate)
        { w with
          entries := mapEntry w.entries eid
            (fun x => { x with period := newPeriod, date := newDate, runSeal := none })
          amendments := ensureAmendments w en.emp [en.period, newPeriod] }

  | deleteEntry {w : World} {eid : EntryId} {en : Entry}
      (hMem : en ∈ w.entries)
      (hId : en.id = eid)
      (hActive : en.active = true)
      (hNotHeld : ¬ isHeldByUnpaid w en.emp en.period en.runSeal)
      (hNotOffLocked : ¬ isLockedByPaidOffCycle w en.runSeal)
      (hNoPending : ∀ ap ∈ w.approvals, ap.entryId ≠ eid) :
      Step payDateOf w (.deleteEntry eid)
        { w with
          entries := mapEntry w.entries eid (fun x => { x with active := false })
          amendments := ensureAmendment w en.emp en.period }

  | tamperSeal {w : World} {eid : EntryId} {mix : Bool} {target : Option RunId}
      (hDirect : target = none ∨ (∃ rid, target = some rid ∧ (w.runs.map (·.id)).contains rid = true) ∨ mix = true)
      (hGuard : guardSealAdmits (w.runs.map (·.id)) true mix target = true) :
      Step payDateOf w (.tamperSeal eid mix target) w

  | createOnCycleRun {w : World} {g : GroupId} {p : Period} {payDate : Date} {emps : List EmpId}
      (hNoDupEmp : emps.Nodup)
      (hPayDate : payDate = payDateOf p)
      (hNoUnpaidGroup : ¬ hasUnpaidInGroup w g)
      (hForward : ∀ r ∈ w.runs, r.group = g → r.kind = .onCycle → r.period < p)
      (hNoPriorPaidSamePeriod : ∀ r ∈ w.runs, ∀ e ∈ emps,
        r.kind = .onCycle → e ∈ r.employees → r.period ≠ p)
      (hNoUnpaidEmp : ∀ e ∈ emps, ¬ hasUnpaidForEmp w e)
      (hNoPendingEmp : ∀ e ∈ emps, ¬ hasAnyPendingApproval w e)
      (hCarriedValid : ∀ a ∈ w.amendments, a.carrier = none → a.emp ∈ emps → a.period < p) :
      Step payDateOf w (.createOnCycleRun g p payDate emps)
        (applyOnCycleRun payDateOf w g p payDate emps)

  | createOffCycleRun
      {w : World} {g : GroupId} {p : Period} {payDate : Date}
      {emps : List EmpId} {carried : List (EmpId × GroupId × Period)} {offEids : List EntryId}
      (hNoDupEmp : emps.Nodup)
      (hNoDupCarried : carried.Nodup)
      (hNonEmpty : carried ≠ [] ∨ offEids ≠ [])
      (hExclusive : carried = [] ∨ offEids = [])
      (hNoUnpaidEmp : ∀ e ∈ emps, ¬ hasUnpaidForEmp w e)
      (hNoPendingEmp : ∀ e ∈ emps, ¬ hasAnyPendingApproval w e)
      (hCarriedOpen : ∀ t ∈ carried,
        ∃ a ∈ w.amendments, a.carrier = none ∧ (a.emp, a.group, a.period) = t ∧ t.1 ∈ emps ∧ t.2.2 ≤ p)
      (hOffEntriesValid : ∀ eid ∈ offEids,
        ∃ en ∈ w.entries, en.id = eid ∧ en.active = true ∧ en.runSeal = none ∧ en.emp ∈ emps)
      (hNonNegCarried : ∀ e ∈ emps,
        sumInts ((buildCarriedLines payDateOf w (carried.filter fun t => t.1 == e)).map (·.amount)) +
        sumInts ((w.entries.filter fun en => offEids.contains en.id && en.emp == e).map (·.amount)) ≥ 0) :
      Step payDateOf w (.createOffCycleRun g p payDate emps carried offEids)
        (applyOffCycleRun payDateOf w g p payDate emps carried offEids)

  | payRun {w : World} {rid : RunId} {r : Run}
      (hMem : r ∈ w.runs)
      (hId : r.id = rid)
      (hUnpaid : r.state = .unpaid)
      (hNoEarlierUnpaid : ∀ r' ∈ w.runs, r'.group = r.group → r'.state = .unpaid → r'.id ≠ r.id →
        ¬ (r'.period < r.period ∨
           (r.kind = .offCycle ∧ r'.kind = .onCycle ∧ r'.period = r.period) ∨
           (r'.period = r.period ∧ r'.runNumber < r.runNumber))) :
      Step payDateOf w (.payRun rid)
        { w with
          runs := w.runs.map fun x => if x.id == rid then { x with state := .paid } else x }

  | deleteUnpaidRun {w : World} {rid : RunId} {r : Run}
      (hMem : r ∈ w.runs)
      (hId : r.id = rid)
      (hUnpaid : r.state = .unpaid)
      (hNoLaterShared : ∀ r' ∈ w.runs, r'.runNumber > r.runNumber →
        ∀ e ∈ r.employees, e ∉ r'.employees) :
      Step payDateOf w (.deleteUnpaidRun rid) (applyDeleteUnpaidRun w r)

  | submitApprovalMove {w : World} {eid : EntryId} {en : Entry}
      {newPeriod : Period} {newDate : Date} {newAmount : Int}
      (hMem : en ∈ w.entries)
      (hId : en.id = eid)
      (hActive : en.active = true)
      (hNotHeldOld : ¬ isHeldByUnpaid w en.emp en.period en.runSeal)
      (hNotHeldNew : ¬ isHeldByUnpaid w en.emp newPeriod none)
      (hNotOffLocked : ¬ isLockedByPaidOffCycle w en.runSeal)
      (hNoPending : ∀ ap ∈ w.approvals, ap.entryId ≠ eid) :
      Step payDateOf w (.submitApprovalMove eid newPeriod newDate newAmount)
        (applySubmitApproval w en newPeriod newDate newAmount)

  | rejectApproval {w : World} {eid : EntryId} {ap : PendingApproval}
      (hMem : ap ∈ w.approvals)
      (hId : ap.entryId = eid) :
      Step payDateOf w (.rejectApproval eid)
        { w with
          entries := mapEntry w.entries eid
            (fun x => { x with
              period := ap.beforePeriod
              date := ap.beforeDate
              amount := ap.beforeAmount
              runSeal := ap.beforeSeal })
          approvals := w.approvals.filter fun x => x.entryId != eid }

  | approveApproval {w : World} {eid : EntryId} {ap : PendingApproval}
      (hMem : ap ∈ w.approvals)
      (hId : ap.entryId = eid)
      (hNotHeldOld : ¬ isHeldByUnpaid w ap.emp ap.beforePeriod ap.beforeSeal)
      (hNotHeldNew : ¬ isHeldByUnpaid w ap.emp ap.afterPeriod none) :
      Step payDateOf w (.approveApproval eid)
        { w with
          approvals := w.approvals.filter fun x => x.entryId != eid
          amendments := ensureAmendments w ap.emp [ap.beforePeriod, ap.afterPeriod] }

  | createTerms {w : World} {t : ContractTerms} {signedPeriod : Period}
      (hFresh : ∀ x ∈ w.terms, x.id ≠ t.id)
      (hActive : t.active = true)
      (hNoUnpaid : ¬ hasUnpaidForEmp w t.emp) :
      Step payDateOf w (.createTerms t signedPeriod)
        { w with
          terms := t :: w.terms
          amendments := ensureAmendments w t.emp (termsTouchedPeriods w t.emp t.effectiveFrom signedPeriod) }

  | deleteTerms {w : World} {tid : TermsId} {t : ContractTerms} {signedPeriod : Period}
      (hMem : t ∈ w.terms)
      (hId : t.id = tid)
      (hActive : t.active = true)
      (hNoUnpaid : ¬ hasUnpaidForEmp w t.emp) :
      Step payDateOf w (.deleteTerms tid signedPeriod)
        { w with
          terms := w.terms.map fun x => if x.id == tid then { x with active := false } else x
          amendments := ensureAmendments w t.emp (termsTouchedPeriods w t.emp t.effectiveFrom signedPeriod) }

  | fulfillRecovery {w : World} {e : EmpId} {p : Period}
      (hObl : ∃ r ∈ w.runs, (e, p) ∈ r.recoveryObligations)
      (hNotYetCarried : ∀ r ∈ w.runs, ∀ t ∈ r.carriedAmendments, ¬ (t.1 = e ∧ t.2.2 = p))
      (hNoUnpaid : ¬ hasUnpaidForEmp w e) :
      Step payDateOf w (.fulfillRecovery e p)
        { w with fulfilledRecoveries := (e, p) :: w.fulfilledRecoveries }

/-- Reflexive-transitive reachability from `World.empty`. -/
inductive Reachable (payDateOf : Period → Date) : World → Prop where
  | init : Reachable payDateOf World.empty
  | step {w₁ w₂ : World} {act : Action} :
      Reachable payDateOf w₁ → Step payDateOf w₁ act w₂ → Reachable payDateOf w₂

end Hrms
