---
name: lesson-to-podcast
description: "Converts e-learning / course text into a human-sounding spoken script ready for Kokoro TTS (open-weight, local) and mp3 export. Use when turning lesson notes, chapters, or course content into podcast audio. Runs two passes: prose -> conversational script, then script -> Kokoro-ready text."
---

# Lesson to Podcast

Turn e-learning or course text into an audio script that (a) reads like a
person talking, not a spec, and (b) makes the TTS engine pronounce it cleanly.
Always apply the repo `unslop` rules on top of this.

## TTS engine: Kokoro

Target output is for **Kokoro-82M** (Apache-2.0, local, runs on the device).
Sources: github.com/hexgrad/kokoro and its `misaki` G2P library.

What matters for how we write for it:
- It reads standard English text well (misaki G2P, espeak-ng fallback for
  out-of-vocabulary words). Numbers, dates, and common abbreviations are
  handled, but write the tricky ones out for safety.
- Pronunciation override: `[Word](/IPA/)` forces how Kokoro says a token.
  Use this for names, jargon, and acronyms instead of misspelling them.
- Newlines and blank lines act as chunk boundaries and pauses in generation.
  Use paragraph breaks as deliberate pacing and section breaks.
- Prosody is driven mostly by punctuation and phrasing. Short sentences with
  real commas/periods give it more to work with.
- It will not speak markdown, emoji, or symbols. Strip them.

## Input

- A text block in the message, or a file path.
- Optional: a Kokoro voice (e.g. af_heart, am_adam) if chosen.
- Optional: a voice-bank reference (path to 3-5 short passages the author
  loves). If given, match that voice. If absent, use the defaults below.

## How to run

Two passes, kept separate. Pass A is for a human listener and an editor. Pass B
is the machine feed. Only B should be sent to Kokoro.

### Pass A - conversational script

Rewrite the source so it sounds spoken and teaches well:

1. Hook: open with the payoff or a concrete question, not "in this module you
   will learn".
2. One idea per short sentence. Vary sentence length; keep most short.
3. Active voice. Allow contractions.
4. Concrete examples and numbers over abstractions.
5. Spoken signposts between sections ("so we covered X; now here's Y") instead
   of headings and bullet lists.
6. Keep it honest: preserve technical accuracy, but say it plainly.
7. Cut throat-clearing, hedging, and the preachy e-learning register.

### Pass B - Kokoro-ready text

Transform Pass A output for the voice engine:

1. Strip markdown, emoji, and anything not spoken. Keep real sentence
   punctuation (periods, commas, question marks).
2. Write out units, symbols, and abbreviations you want said literally.
   Otherwise keep the term and override pronunciation (step 3).
3. Pronunciation override: wrap any token Kokoro may misread (proper nouns,
   jargon, acronyms) as `[Token](/ipa/)` with a correct IPA transcription,
   e.g. `[Kokoro](/kˈOkəɹO/)`. Do not use this for common words.
4. Use paragraph breaks deliberately: a new paragraph is a pause / section
   break in the audio. Do not put every sentence on its own line.
5. Do not change meaning or facts from Pass A.

## Phrase denylist

These and similar puffed collocations make text read as AI. Cut or rewrite:

- intricate interplay, complex and multifaceted, multifaceted approach
- played a crucial role, it is important to note, worth noting that
- delve into, landscape (as in "the landscape of"), tapestry, nuanced
- in conclusion, in today's fast-paced world, remember that
- furthermore / moreover sentence-openers used repeatedly

Prefer plain verbs and concrete nouns.

## Do / Avoid

Do: short sentences, active voice, specifics, honest signposts, contractions,
paragraph breaks as pauses, `[Token](/ipa/)` overrides for tricky words.
Avoid: bullet lists, headings, hedging, filler, AI tells from the denylist,
markdown/emoji/symbols left for TTS, overrides on common words.

## Voice default

If no voice bank is given, aim for a plain, confident, friendly register: an
expert explaining to one interested person. No jargon you haven't just defined.

## Output format

Return Pass B as the deliverable text, ready to paste into Kokoro. Precede it
with a one-line note saying it is Pass B and ready for TTS. If asked, also
return Pass A for editor review. Keep both under the same message so they can
be compared.
