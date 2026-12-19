import Allocation

set_option warningAsError true

open FireFormal

def partitions : List (List Nat) :=
  [[10000], [1, 9999], [9999, 1], [5000, 5000], [3333, 6667],
   [6667, 3333], [3333, 3333, 3334], [3334, 3333, 3333],
   [2500, 2500, 2500, 2500], [1, 1, 9998], [1234, 5678, 3088],
   List.replicate 10 1000, List.replicate 100 100,
   List.replicate 99 1 ++ [9901]]

def amounts : List Nat :=
  [0, 1, 2, 3, 4, 5, 9, 10, 11, 99, 100, 101, 9999, 10000,
   10001, 123456789, 99999999999999, 100000000000000,
   100000000000001, 999999999999999]

def emit (c : Nat) (negative : Bool) (shares : List Nat) : IO Unit := do
  let weights := String.intercalate "," (shares.map toString)
  let result := String.intercalate "," ((allocate c shares).map fun r =>
    s!"{r.1.index}:{signedValue negative r.2}")
  IO.println s!"{signedValue negative c}\t{weights}\t{result}"

def main : IO Unit := do
  for c in amounts do
    for shares in partitions do
      if shares.sum != 10000 then
        throw (IO.userError "invalid fixture weights")
      emit c false shares
      emit c true shares
