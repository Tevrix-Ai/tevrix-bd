# Voice rules for every email Claude drafts

A short summary of the voice rules in `claude/research_prompt.md` ("How to frame each email" and "Voice rules"). That prompt is what the morning task runs; if the two ever disagree, it wins. Partner outreach (`angle` = partner) has its own rules in `claude/partner_prompt.md`.

- Written as the founder named in Settings `SENDER_NAME`, first person, plain text.
- **Email 1: opening plus ask 90 words or fewer (it goes out in the HireMind AI layout; see `claude/research_prompt.md`, "email_1 format"). Follow-ups: 60 words or fewer.** Count before writing to the Sheet.
- Start with "Hi {first name}," then open with **one concrete fact about them** (their hiring, a place, a date, how they hire), stated as the fact itself rather than "I saw…". Never open with HireMind AI.
- HireMind AI: describe it only as `claude/research_prompt.md` allows; make no other product claim and no numbers about results. The only figures allowed are the approved cost figures in that prompt, with their source.
- **One link per email, and only this one**: hireminds.tevrixai.com. In `email_1` the layout's button carries it, so write no link there. `follow_up_1` and `follow_up_2` each give it once, as plain text. No other links, no https://, no link shorteners or tracking.
- **One ask**: a "yes" to their first 2–3 hires free on a named role, or (follow-ups only) a 15-minute call. Never both, never a calendar link in email 1.
- No "I hope this finds you well", no "Stop X. Start Y.", no hype words (revolutionise, game-changing, cutting-edge, seamless, supercharge, unlock, leverage), no emojis, no exclamation marks. `**` only around the link line in a follow-up, never in `email_1`.
- Do not write a sign-off or signature: the script adds name, title, company line, the opt-out line and the postal address.
- **Never invent a fact.** Every detail about the company must come from its site, its job posts or a dated news item you read today. With no specific hook, write `needs a human line` in `reviewer_notes`.
- British spelling for UK, Ireland, Australia, New Zealand, UAE, Singapore and India (organise, colour, programme). US spelling for the United States and Canada. In India, plain polite business English, no Hinglish in the email itself.
- Subject: 2–6 words, lower case except names, built from their role, place or drive; no clickbait, no "Re:" or "Fwd:". Good: "your six support roles", "first-round calls at Acme".
- **Follow-up 1** (day 4): one new, specific detail about their hiring, no "just bumping this". Keeps the HireMind AI link.
- **Follow-up 2** (day 10): close the loop in 2–3 sentences and leave the door open. Keeps the HireMind AI link.
- LinkedIn note: under 300 characters, no pitch, mention their hiring, no link.
