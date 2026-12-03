# Making AI writing sound human for e-learning → mp3 podcasts

Research into existing "skills" that improve LLM writing, applied to e-learning
text converted to mp3 (external TTS), plus harness changes that push every
written output toward excellent prose.

## Scope and search-coverage caveat

Second pass. The local SearXNG recovered partway: brave + mwmbl answer, so
primary sources were reachable directly. But the index is still thin on niche
topics: no reliable way to aggregate community "praise" (Reddit/localLLaMA
threads) or to read ElevenLabs' own guidance page (it renders via JS and comes
back empty). Where I say "prominent, unvetted," that reflects this. Verified
claims have a source; the rest is clearly labelled.

## Core finding (updated)

There is no single universally praised "make my AI writing human" skill.
Improving it is structural. New evidence from one real test of Anthropic's own
feature confirms the pitfalls:

- In Nov Anthropic added selectable tones to Claude.ai (Concise / Explanatory /
  Formal) plus "custom writing style", where you paste samples and Claude
  generates a style prompt. Testing showed the generated style text was generic
  (~three sentences) and the bundled "user examples" were auto-generated, not
  the originals. Manually pasting real author samples still left output clearly
  AI-identifiable.
- The detector flagged high-frequency AI collocations: "complex and
  multifaceted" ~700x more common in AI than human text, "intricate interplay"
  ~100x, "played a crucial role" ~70x.

Lesson: voice adjectives and even real exemplars are weak. You need explicit,
phrase-level do/don't rules (a denylist of AI tells) plus structural craft
rules, applied deliberately. That is exactly what an anti-slop skill does.

Source: pangram.com/blog/claude-writing-styles (Can AI detection catch Claude
writing styles? — single third-party detector's numbers, treat as indicative
not gospel).

## The skills format

Anthropic Agent Skills: folder with a SKILL.md (YAML frontmatter + instructions)
loaded on demand. Reference implementation is the public anthropics/skills repo;
open standard at agentskills.io. A skill is the right home for a writing
process because it bundles rules, examples, and checklist into one reusable,
versionable unit.

Source: https://github.com/anthropics/skills (read directly). Contains
brand-guidelines and docx/pdf/pptx/xlsx document skills. brand-guidelines is the
closest official pattern to what you want: supply a voice/brand guide, and the
skill makes produced writing follow it. See also
https://cloud.google.com/discover/ai-agent-skills for the general concept.

## Candidate writing skills (verify before adopting)

From the skills.sh registry leaderboard (skills.sh/, read directly), the
writing-related entries to check individually:
- copywriting, edit-article – polish / rewrite passes.
- impeccable, brandkit – voice and quality control.
- anti-ui-slop, gpt-taste – anti-slop taste checks.
- caveman – plain, concise, low-fluff (useful contrast to preachy e-learning).

You already run the same idea internally via unslop (~/.agents/skills/unslop)
and writing-for-agents. Reuse that engine; point it at a voice bank and add a
spoken-word pass, rather than hunting one praised public skill.

## What changes for text read aloud (external TTS)

Readable prose and spoken prose diverge. General third-party-TTS provider
guidance (rules are common across ElevenLabs-class engines; confirm the exact
provider's docs since pages were not extractable here):
- Short sentences, one idea each. Long clauses wreck prosody and pacing.
- Active voice, contractions allowed, write like speech not a spec.
- Convert what a reader decodes visually into words the TTS can say: numbers,
  units, symbols (&, %, ->), non-ASCII characters.
- Resolve homographs; give phonetic hints for jargon/names ("API" as "A-P-I" or
  spell the expansion).
- Punctuation is timing: periods and commas create pauses. Cut dense clauses
  that rush the voice. Drop heavy markdown/emoji.
- Concrete examples over abstractions (aids retention in e-learning).
- Spoken signposts in a course ("we covered X; next, Y") instead of silent
  headings and bullets a voice cannot render.
- Cut the preachy e-learning register and "in this module you will learn"
  throat-clearing.

Two-pass pipeline:
1. source e-learning text → conversational script (voice + craft + unslop rules)
2. script → TTS-ready text (number/abbreviation expansion, phonetic hints,
   pause punctuation). Keep passes separate so prose edits don't fight
   pronunciation edits.

## Tuning the harness toward excellent writing (pi)

Layered, so rules apply to every output:
1. Phrase denylist at harness level. Extend the always-on writing rule (pi
   AGENTS already forces unslop) with the AI-collocation class from the Pangram
   finding: ban puffed pairs like "intricate interplay", "played a crucial
   role", "complex and multifaceted"; ban throat-clearing and em-dash overuse.
2. Voice bank in memory. Keep 3-5 short real passages you love in a voice/ or
   memory file and reference the path from the writing skill, instead of
   describing tone with adjectives. brand-guidelines works this way.
3. Purpose-built pipeline skill: "turn this lesson into a podcast script" runs
   the two passes above in one call.
4. Golden before/after pair in memory so the model diffs its draft against the
   standard before returning.
5. Keep the writing prompt in the prompt library, versioned, so it survives
   context resets.

## Sources
- anthropics/skills repo (format, brand-guidelines, document skills):
  https://github.com/anthropics/skills
- Agent Skills standard: https://agentskills.io ; Google explainer:
  https://cloud.google.com/discover/ai-agent-skills
- skills.sh registry: https://skills.sh/
- Claude writing styles / AI-tell phrase evidence:
  https://www.pangram.com/blog/claude-writing-styles
- Local skills in use: unslop, writing-for-agents, ~/.agents/skills/

## Follow-ups
- Amass praise sentiment (Reddit/localLLaMA) once search engines have real keys.
- Confirm ElevenLabs' style/pronunciation rules from its docs (JS-blocked here)
  before finalizing the TTS pass.
