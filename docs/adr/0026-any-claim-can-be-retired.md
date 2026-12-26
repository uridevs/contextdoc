# ADR-0026: Any claim can be retired, and that is final

- Status: accepted
- Date: 2026-12-25
- Changes: the life of a claim in `docs/architecture.md`. Refines ADR-0006

## Context and problem statement

Today a claim can go to `retired` only from `confirmed` or `in-doubt`. One that an agent wrote and nobody confirmed cannot be taken out, so whoever sees that it is false would have to confirm it first, or edit the file.

## Considered options

1. Any claim in a capability can be retired by a person on the list, and stays in the file.
2. An unconfirmed claim is deleted. Its record would name a claim that is nowhere, and nobody would know why it went.
3. Retiring can be undone. It needs rules for what is confirmed again, and with which code.

## Decision

Option 1.

- `retire` takes any claim that is not retired yet, however it is shown, also as "not checked". It needs a reason and the answer of a person on the list (ADR-0024). The question says that it cannot be undone. It does not need the code, which may be gone.
- **It stays in its capability file,** with its text, its ties and who confirmed it. `show` and the views leave it out and `check` does not compare it. `show` says how many are retired, `show --retired` lists them with their ids, and `trace` still tells the history of each.
- Every command that would change it is refused, saying that it is retired: `link`, `relink`, `unlink`, `accept`, `confirm`, `reaffirm`, `correct` and `retire`.
- If it was a mistake, a new claim is written. `claim add --replaces <claim>` stores the id of the old one in `replaces`, and the old one has to exist and be retired: the command refuses it if not, and `lint` reports it. Only the new one stores it, and `trace` tells it in the history of both.
- A claim that is still `proposed` is in no capability yet: its change record is discarded, and nothing is retired.

## Consequences

- In `docs/architecture.md`, with the code, the row of `retired` becomes "`inferred`, `confirmed`, `in-doubt` → `retired`: a person on the list retires it, with a reason. Nothing leaves this state", and `Claim` gets `replaces`.
- When one branch retires a claim and the other gives any other answer about it, such as another text, there is always a conflict (`answeredIn`, ADR-0024). So nobody retires without knowing a text that the other branch wrote. The side to keep is the retired one, because retiring is final: if the other is kept, `lint` reports it as an error, and `retire` mends it. It does not matter which other lines git joined by itself, such as the value of its code: of a retired claim, `lint` gives them as a note and never as an error (ADR-0024). If the new text was the good one, it is written as a new claim that replaces this one.
- Capability files only grow. What is retired is a few lines each, and git would keep it anyway.
- Its id is never used again.
