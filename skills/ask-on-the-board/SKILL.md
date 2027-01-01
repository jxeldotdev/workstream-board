---
name: ask-on-the-board
description: >-
  Ask the user for decisions on the workstream board and keep working. Use
  before you ask for a choice or an approval in the chat, or stop for one, and
  when an answer from the board arrives.
---

# Ask on the board

The user reads your brief days later, on a phone, with no memory of the work.

## 1. Is it theirs to decide?

Ask when it depends on what the user wants, and they would mind finding out later: what people see, money, data, risk, scope. Settle the rest and report it.

## 2. Write the brief

See `workstream-board msg --help`. Subagents add `--as <own name>` to every call. Start one thread per job, then fill in and send `msg ask --template`:

```json
{
  "title": "Keep dental visit reminders as texts, or move to email",
  "situation": "Fernhill is the booking website of a dental clinic with 900 patients. It texts them the day before a visit. The service that sends the texts closes on 1 March. My replacement works in testing but costs more.",
  "question": "Should reminders stay as texts, or go out by email?",
  "impact": "All patients and the bill: texts go from $20 to $70 a month, email is free. Without an answer, texts go live on 20 February.",
  "options": [
    {
      "key": "a",
      "label": "Keep texts",
      "what": "I connect the new text service.",
      "result": "Patients notice nothing. It costs $50 more a month.",
      "risk": "The price can rise. The contract is monthly."
    },
    {
      "key": "b",
      "label": "Move to email",
      "what": "I send the same reminder by email.",
      "result": "It is free. 210 patients without email get none.",
      "risk": "More missed visits, at $90 each. I cannot tell how many."
    }
  ],
  "recommend": { "key": "a", "why": "One missed visit costs more than the $50 that email saves." },
  "undo": "Change one setting. It takes minutes.",
  "waits": null,
  "meanwhile": "I finish the texts. For email, I write it and change the setting.",
  "links": []
}
```

Reread it as a stranger: names are explained, and guesses called guesses. The other options get their best case. `impact` says when an answer matters and what happens without one. Facts that cannot change the choice are gone. If a fact proves wrong, withdraw and ask again.

## 3. Go on

With `waits` null, take your option now and keep it easy to change. With `waits` set, do everything around that step. Silence is not approval.

## 4. Take the answer

A hook may show it. Run `msg inbox` between steps and before you finish. When only a waiting step is left, run `msg wait` in the background.

- **Your option:** go on.
- **Another option:** change and recheck the work, and tell the thread.
- **Written words:** they outrank the options. Answer questions with `msg say`. Settle small gaps yourself.
- **An answer in the chat:** withdraw the card.
- **None when you finish:** report the open decision and what you did.
