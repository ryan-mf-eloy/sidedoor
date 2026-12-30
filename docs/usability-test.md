# Usability test script

For watching 3 to 5 people who have never used Sidegate. Each session takes about 40
minutes. The aim is to find what confuses, not to grade the person.

## Before

Start with an empty installation, in another folder and on other ports:

```bash
SIDEGATE_HOME=/tmp/sidegate-test sidegate start --port 4910 --ingest-port 4911 --open
```

Invite people who integrate APIs in their daily work: at least one from the back end
and one from the front end. Ask for permission to record the screen.

## During

- Say: "I am testing the product, not you. Please think aloud."
- Read the task and explain nothing else. If they ask for help, ask back: "What would
  you do if I were not here?"
- Help only after three minutes without progress, and note that you did.

## Tasks

1. Looking only at this screen, what is this product for?
2. Create an address that receives events from Stripe and checks their signature.
3. Send a test event and say how much was paid.
4. Create a fake API that answers `GET /orders/123` with the number that was asked for.
5. Make it answer with error 422 when `amount` is above 1000.
6. Find out why a notification sent to your app did not arrive.
7. Connect an AI agent that may look, but not change anything.
8. Keep a copy of the configuration in your project.

## What to write down

| Task | Finished? | Needed help? | Time | Where they got stuck (exact words on screen) |
| --- | --- | --- | --- | --- |
| 1 | | | | |

At the end, ask: "What was the hardest part?" and "What did you expect to find and did
not?"

## What to do with it

- Two or more people got stuck at the same point: fix it before telling the world.
- Someone misunderstood what would become public, or what an agent may do: always fix
  it, even if it was only one person.
- One person hesitated and went on alone: note it and watch for it next time.
