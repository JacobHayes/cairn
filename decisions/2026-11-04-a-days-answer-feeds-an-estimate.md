# A days answer feeds an estimate

Question: when how long work takes is settled per journey, by asking, how does the answer reach the work's estimate, and in what unit are estimates?

Call: a decision of answer type `days` may name, with `feeds_estimate`, one deliverable or action. While its answer is in effect (decided and relevant) that answer is the node's estimate; otherwise the node's own authored estimate is. The authored estimate is the plan's value until someone answers, and the decision stays open, so this is no default answer. Feeding adds no dependency: an author who wants the work to wait for the answer adds the edge. A days decision takes only the `answered` condition. Estimates, offsets and days answers are whole calendar days in the deployment's time zone, and the schema says so on the type.

Alternatives: a general `number` answer type (it would need numeric condition operators to earn its place, and nothing yet asks for them); making estimates journey state like weights, so anyone can retype them without a proposal (it removes the proposal step but keeps two values to copy between, and the open question that prompts the number is lost); leaving it to the guide (the copy still drifts, and in a journey the copy is a structural write).

What would change it: a decision whose number is not a duration, or a need to branch on a number, which would argue for a `number` type with comparison operators.
