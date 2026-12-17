# Voice rules for every email Claude drafts

A short summary of the voice rules in `claude/research_prompt.md` ("How to frame each email" and "Voice rules"). That prompt is what the morning task runs; if the two ever disagree, it wins. Partner outreach (`angle` = partner) has its own rules in `claude/partner_prompt.md`.

- Written as the founder named in Settings `SENDER_NAME`, first person, plain text.
- **Email 1: 90 words or fewer. Follow-ups: 60 words or fewer.** Count before writing to the Sheet.
- Start with "Hi {first name}," then open with **one concrete fact about them** (their hiring, a place, a date, how they hire), stated as the fact itself rather than "I saw…". Never open with HireMinds.
- HireMinds gets **one sentence, in bold**, with the site in brackets and their own roles named: `**HireMinds (hireminds.tevrixai.com) runs a short first-round interview with every applicant for your <their roles> and gives your team a scored shortlist with transcripts.**` For India add "in English or Hinglish" after "interview". No other product claim and no numbers about results.
- **One link per email, and only this one**: hireminds.tevrixai.com, as plain text, once in `email_1`, `follow_up_1` and `follow_up_2`. No other links, no https://, no link shorteners or tracking, and no calendar link in email 1.
- **One ask**: a 15-minute call, or the free month on one of their named roles. Never both.
- No "I hope this finds you well", no "Stop X. Start Y.", no hype words (revolutionise, game-changing, cutting-edge, seamless, supercharge, unlock, leverage), no emojis, no exclamation marks. `**` only around the HireMinds sentence or line.
- Do not write a sign-off or signature: the script adds name, title, company line, the opt-out line and the postal address.
- **Never invent a fact.** Every detail about the company must come from its site, its job posts or a dated news item you read today. With no specific hook, write `needs a human line` in `reviewer_notes`.
- British spelling for UK, Ireland, Australia, New Zealand, UAE, Singapore and India (organise, colour, programme). US spelling for the United States and Canada. In India, plain polite business English, no Hinglish in the email itself.
- Subject: 2–6 words, lower case except names, built from their role, place or drive; no clickbait, no "Re:" or "Fwd:". Good: "your six support roles", "first-round calls at Acme".
- **Follow-up 1** (day 4): one new, specific detail about their hiring, no "just bumping this". Keeps the HireMinds link.
- **Follow-up 2** (day 10): close the loop in 2–3 sentences and leave the door open. Keeps the HireMinds link.
- LinkedIn note: under 300 characters, no pitch, mention their hiring, no link.
