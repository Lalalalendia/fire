import Lean

set_option warningAsError true
set_option autoImplicit false

namespace FireFormal

/-- Exact, nonnegative minor-unit model. The denominator is 10000 basis points. -/
structure Part where
  index : Nat
  weighted : Nat
  deriving Repr, DecidableEq

def Part.base (p : Part) : Nat := p.weighted / 10000
def Part.rem (p : Part) : Nat := p.weighted % 10000
def Part.eligible (p : Part) : Nat := if p.rem = 0 then 0 else 1

def sumBy (f : Part → Nat) : List Part → Nat
  | [] => 0
  | p :: ps => f p + sumBy f ps

def makeParts (c i : Nat) : List Nat → List Part
  | [] => []
  | s :: ss => ⟨i, c * s⟩ :: makeParts c (i + 1) ss

/-- Independent insertion ranking: largest remainder, then earliest input index. -/
def insertPart (p : Part) : List Part → List Part
  | [] => [p]
  | q :: qs =>
    if q.rem < p.rem ∨ (p.rem = q.rem ∧ p.index < q.index) then
      p :: q :: qs
    else
      q :: insertPart p qs

def sortParts : List Part → List Part
  | [] => []
  | p :: ps => insertPart p (sortParts ps)

theorem insert_sum (f : Part → Nat) (p : Part) (ps : List Part) :
    sumBy f (insertPart p ps) = f p + sumBy f ps := by
  induction ps with
  | nil => simp [insertPart, sumBy]
  | cons q qs ih =>
    simp only [insertPart]
    split <;> simp only [sumBy, ih] <;> omega

theorem sort_sum (f : Part → Nat) (ps : List Part) :
    sumBy f (sortParts ps) = sumBy f ps := by
  induction ps with
  | nil => rfl
  | cons p ps ih =>
    simp [sortParts, insert_sum, sumBy, ih]

theorem weighted_total (c i : Nat) (shares : List Nat) :
    sumBy Part.weighted (makeParts c i shares) = c * shares.sum := by
  induction shares generalizing i with
  | nil => simp [makeParts, sumBy]
  | cons s ss ih =>
    simp [makeParts, sumBy, ih, Nat.mul_add]

theorem division_total (ps : List Part) :
    10000 * sumBy Part.base ps + sumBy Part.rem ps =
      sumBy Part.weighted ps := by
  induction ps with
  | nil => simp [sumBy]
  | cons p ps ih =>
    have h := Nat.div_add_mod p.weighted 10000
    simp only [sumBy, Part.base, Part.rem] at *
    omega

theorem part_bound (p : Part) :
    p.rem ≤ 9999 * p.eligible := by
  have hm := Nat.mod_lt p.weighted (by decide : 0 < 10000)
  unfold Part.eligible Part.rem
  split <;> omega

theorem parts_bound (ps : List Part) :
    sumBy Part.rem ps ≤ 9999 * sumBy Part.eligible ps := by
  induction ps with
  | nil => simp [sumBy]
  | cons p ps ih =>
    have h := part_bound p
    simp only [sumBy]
    omega

/-- Award at most one unit to each ranked part with a nonzero remainder.
    The eligibility guard is redundant for valid shares, but makes the
    strict error bound explicit. -/
def award (n : Nat) : List Part → List (Part × Nat)
  | [] => []
  | p :: ps =>
    let bonus := min n p.eligible
    (p, p.base + bonus) :: award (n - bonus) ps

def awardSum : List (Part × Nat) → Nat
  | [] => 0
  | r :: rs => r.2 + awardSum rs

theorem award_sum (n : Nat) (ps : List Part)
    (h : n ≤ sumBy Part.eligible ps) :
    awardSum (award n ps) = sumBy Part.base ps + n := by
  induction ps generalizing n with
  | nil =>
    have hn : n = 0 := by
      change n ≤ 0 at h
      omega
    simp [award, awardSum, sumBy, hn]
  | cons p ps ih =>
    change n ≤ p.eligible + sumBy Part.eligible ps at h
    have hrest : n - min n p.eligible ≤ sumBy Part.eligible ps := by
      by_cases hn : n ≤ p.eligible
      · rw [Nat.min_eq_left hn]
        omega
      · rw [Nat.min_eq_right (by omega : p.eligible ≤ n)]
        omega
    change (p.base + min n p.eligible) +
      awardSum (award (n - min n p.eligible) ps) =
        p.base + sumBy Part.base ps + n
    rw [ih _ hrest]
    have hmin := Nat.min_le_left n p.eligible
    omega

theorem round_error (p : Part) (b : Nat) (hb : b ≤ p.eligible) :
    (p.base + b) * 10000 < p.weighted + 10000 ∧
      p.weighted < (p.base + b) * 10000 + 10000 := by
  have hm := Nat.mod_lt p.weighted (by decide : 0 < 10000)
  have hd := Nat.div_add_mod p.weighted 10000
  unfold Part.eligible Part.rem at hb
  unfold Part.base
  split at hb <;> omega

theorem award_error (n : Nat) (ps : List Part) (r : Part × Nat)
    (h : r ∈ award n ps) :
    r.2 * 10000 < r.1.weighted + 10000 ∧
      r.1.weighted < r.2 * 10000 + 10000 := by
  induction ps generalizing n with
  | nil => simp [award] at h
  | cons p ps ih =>
    simp only [award, List.mem_cons] at h
    rcases h with h | h
    · subst r
      exact round_error p _ (Nat.min_le_right n p.eligible)
    · exact ih _ h

def allocate (c : Nat) (shares : List Nat) : List (Part × Nat) :=
  let parts := makeParts c 0 shares
  award (c - sumBy Part.base parts) (sortParts parts)

theorem allocate_conserves (c : Nat) (shares : List Nat)
    (hs : shares.sum = 10000) : awardSum (allocate c shares) = c := by
  have ht := division_total (makeParts c 0 shares)
  rw [weighted_total c 0 shares, hs] at ht
  have hr := parts_bound (makeParts c 0 shares)
  have hb : sumBy Part.base (makeParts c 0 shares) ≤ c := by omega
  have he : c - sumBy Part.base (makeParts c 0 shares) ≤
      sumBy Part.eligible (sortParts (makeParts c 0 shares)) := by
    rw [sort_sum]
    omega
  unfold allocate
  rw [award_sum _ _ he, sort_sum]
  omega

theorem allocate_error (c : Nat) (shares : List Nat) (r : Part × Nat)
    (h : r ∈ allocate c shares) :
    r.2 * 10000 < r.1.weighted + 10000 ∧
      r.1.weighted < r.2 * 10000 + 10000 :=
  award_error _ _ r h

def signedValue (negative : Bool) (a : Nat) : Int :=
  if negative then -(Int.ofNat a) else Int.ofNat a

theorem sign_symmetry (a : Nat) :
    signedValue true a = -(signedValue false a) := rfl

#print axioms allocate_conserves
#print axioms allocate_error
#print axioms sign_symmetry

end FireFormal
